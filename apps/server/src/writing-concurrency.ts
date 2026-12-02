import { createHash, randomBytes, randomUUID } from "node:crypto";

const LEASE_MS = 45_000;
const TICKET_MS = 60_000;

export type WritingLease = { leaseId: string; leaseToken: string; fencingToken: number; expiresAt: number };
type LeaseRecord = { leaseId: string; tokenHash: string; ownerSessionId: string; ownerClientId: string; fencingToken: number; expiresAt: number };
type TicketRecord = { ticketHash: string; sourceSessionId: string; sourceClientId: string; projectIdentity: string; documentId: string; recipientClientId: string; permission: "READ_WRITE"; expectedEtag: string; expiresAt: number };

/** Process-local, fail-closed ownership and one-use handoff grants for writing documents. */
export class WritingConcurrency {
  private readonly leases = new Map<string, LeaseRecord>();
  private readonly tickets = new Map<string, TicketRecord>();
  private readonly expiredOwners = new Set<string>();
  private readonly locks = new Map<string, Promise<void>>();
  private fencing = 0;
  constructor(private readonly now: () => number = Date.now) {}

  async acquire(projectIdentity: string, documentId: string, sessionId: string, clientId: string): Promise<WritingLease> {
    const key = this.key(projectIdentity, documentId);
    this.validateClient(clientId);
    return this.withLock(key, async () => {
      const current = this.liveLease(key);
      if (current) throw new WritingConcurrencyError(423, "WRITING_DOCUMENT_LOCKED", "Another editor currently owns this document");
      if (this.expiredOwners.has(`${key}\u0000${sessionId}\u0000${clientId}`)) throw new WritingConcurrencyError(423, "WRITING_OWNER_EXPIRED", "This editor lease expired; reload the document to establish a new editing instance");
      const leaseToken = randomBytes(32).toString("base64url");
      const record: LeaseRecord = { leaseId: randomUUID(), tokenHash: this.hash(leaseToken), ownerSessionId: sessionId, ownerClientId: clientId, fencingToken: ++this.fencing, expiresAt: this.now() + LEASE_MS };
      this.leases.set(key, record);
      return { leaseId: record.leaseId, leaseToken, fencingToken: record.fencingToken, expiresAt: record.expiresAt };
    });
  }

  async renew(projectIdentity: string, documentId: string, sessionId: string, clientId: string, leaseToken: string): Promise<WritingLease> {
    const key = this.key(projectIdentity, documentId);
    return this.withLock(key, async () => {
      const current = this.liveLease(key); this.assertOwner(current, sessionId, leaseToken, true, clientId);
      current.expiresAt = this.now() + LEASE_MS;
      return { leaseId: current.leaseId, leaseToken, fencingToken: current.fencingToken, expiresAt: current.expiresAt };
    });
  }

  async release(projectIdentity: string, documentId: string, sessionId: string, clientId: string, leaseToken: string): Promise<void> {
    const key = this.key(projectIdentity, documentId);
    await this.withLock(key, async () => { const current = this.liveLease(key); this.assertOwner(current, sessionId, leaseToken, true, clientId); this.leases.delete(key); });
  }

  async withOwner<T>(projectIdentity: string, documentId: string, sessionId: string, clientId: string, leaseToken: string, operation: () => Promise<T>): Promise<T> {
    return this.withLock(this.key(projectIdentity, documentId), async () => {
      const current = this.liveLease(this.key(projectIdentity, documentId)); this.assertOwner(current, sessionId, leaseToken, true, clientId);
      return operation();
    });
  }

  async createTicket(projectIdentity: string, documentId: string, sourceSessionId: string, sourceClientId: string, leaseToken: string, expectedEtag: string, currentEtag: string, recipientClientId: string): Promise<{ ticket: string; expiresAt: number }> {
    return this.withLock(this.key(projectIdentity, documentId), async () => {
      const current = this.liveLease(this.key(projectIdentity, documentId)); this.assertOwner(current, sourceSessionId, leaseToken, true, sourceClientId);
      if (!expectedEtag || expectedEtag !== currentEtag) throw new WritingConcurrencyError(409, "DOCUMENT_SAVE_CONFLICT", "Save the current revision before transferring editing ownership");
      if (!recipientClientId.trim() || recipientClientId.length > 200) throw new WritingConcurrencyError(400, "INVALID_RECIPIENT", "A recipient client identifier is required");
      const ticket = randomBytes(32).toString("base64url");
      this.tickets.set(this.hash(ticket), { ticketHash: this.hash(ticket), sourceSessionId, sourceClientId, projectIdentity, documentId, recipientClientId, permission: "READ_WRITE", expectedEtag, expiresAt: this.now() + TICKET_MS });
      return { ticket, expiresAt: this.now() + TICKET_MS };
    });
  }

  async consumeTicket(ticket: string, recipientClientId: string, targetSessionId: string, projectIdentity: string, documentId: string, currentEtag: string): Promise<WritingLease> {
    const ticketHash = this.hash(ticket); const pending = this.tickets.get(ticketHash);
    if (!pending) throw new WritingConcurrencyError(410, "WRITING_TICKET_INVALID", "The transfer ticket is invalid, expired, revoked, or already used");
    return this.withLock(this.key(pending.projectIdentity, pending.documentId), async () => {
      const grant = this.tickets.get(ticketHash);
      if (!grant || grant.expiresAt <= this.now()) { this.tickets.delete(ticketHash); throw new WritingConcurrencyError(410, "WRITING_TICKET_INVALID", "The transfer ticket is invalid, expired, revoked, or already used"); }
      if (grant.recipientClientId !== recipientClientId || grant.projectIdentity !== projectIdentity) throw new WritingConcurrencyError(403, "WRITING_TICKET_SCOPE_MISMATCH", "The transfer ticket is not valid for this client or project");
      if (grant.documentId !== documentId) throw new WritingConcurrencyError(403, "WRITING_TICKET_SCOPE_MISMATCH", "The transfer ticket is scoped to a different document");
      if (grant.permission !== "READ_WRITE") throw new WritingConcurrencyError(403, "PERMISSION_ESCALATION", "The transfer cannot grant more permission than its source session");
      if (grant.expectedEtag !== currentEtag) throw new WritingConcurrencyError(409, "DOCUMENT_SAVE_CONFLICT", "The document changed after the transfer was prepared");
      const key = this.key(projectIdentity, grant.documentId); const current = this.liveLease(key);
      this.assertOwner(current, grant.sourceSessionId, "", false, grant.sourceClientId);
      this.tickets.delete(ticketHash);
      const leaseToken = randomBytes(32).toString("base64url");
      const record: LeaseRecord = { leaseId: randomUUID(), tokenHash: this.hash(leaseToken), ownerSessionId: targetSessionId, ownerClientId: recipientClientId, fencingToken: ++this.fencing, expiresAt: this.now() + LEASE_MS };
      this.leases.set(key, record);
      return { leaseId: record.leaseId, leaseToken, fencingToken: record.fencingToken, expiresAt: record.expiresAt };
    });
  }

  revokeTicket(ticket: string, sourceSessionId: string): boolean {
    const hash = this.hash(ticket); const current = this.tickets.get(hash);
    if (!current || current.sourceSessionId !== sourceSessionId) return false;
    this.tickets.delete(hash); return true;
  }

  async revokeSession(sessionId: string): Promise<void> {
    for (const [key, lease] of this.leases) if (lease.ownerSessionId === sessionId) {
      await this.withLock(key, async () => { if (this.leases.get(key)?.ownerSessionId === sessionId) this.leases.delete(key); });
    }
    for (const [key, ticket] of this.tickets) if (ticket.sourceSessionId === sessionId) this.tickets.delete(key);
  }

  private liveLease(key: string): LeaseRecord | undefined {
    const lease = this.leases.get(key);
    if (lease && lease.expiresAt <= this.now()) { this.expiredOwners.add(`${key}\u0000${lease.ownerSessionId}\u0000${lease.ownerClientId}`); this.leases.delete(key); return undefined; }
    return lease;
  }
  private assertOwner(lease: LeaseRecord | undefined, sessionId: string, token: string, checkToken = true, clientId?: string): asserts lease is LeaseRecord {
    if (!lease || lease.ownerSessionId !== sessionId || (clientId !== undefined && lease.ownerClientId !== clientId) || (checkToken && lease.tokenHash !== this.hash(token))) throw new WritingConcurrencyError(423, "WRITING_LEASE_REQUIRED", "This editor no longer owns the writing document");
  }
  private validateClient(clientId: string) { if (!/^[a-zA-Z0-9_-]{16,128}$/.test(clientId)) throw new WritingConcurrencyError(400, "INVALID_WRITING_CLIENT", "A valid ephemeral editor client identifier is required"); }
  private key(project: string, doc: string) { return `${project}\u0000${doc}`; }
  private hash(value: string) { return createHash("sha256").update(value).digest("hex"); }
  private async withLock<T>(key: string, action: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(key) ?? Promise.resolve(); let release!: () => void;
    const next = new Promise<void>((resolve) => { release = resolve; });
    const chained = previous.then(() => next); this.locks.set(key, chained);
    await previous;
    try { return await action(); } finally { release(); if (this.locks.get(key) === chained) this.locks.delete(key); }
  }
}

export class WritingConcurrencyError extends Error {
  constructor(readonly statusCode: number, readonly code: string, message: string) { super(message); }
}
