import { describe, expect, it } from "vitest";
import { WritingConcurrency, WritingConcurrencyError } from "../apps/server/src/writing-concurrency.js";

describe("writing concurrency contracts", () => {
  it("expires leases and prevents an expired editor instance from silently reacquiring ownership", async () => {
    let now = 1_000;
    const concurrency = new WritingConcurrency(() => now);
    const first = await concurrency.acquire("project-a", "doc-a", "session-a", "client-instance-0001");
    await expect(concurrency.acquire("project-a", "doc-a", "session-b", "client-instance-0002")).rejects.toMatchObject({ statusCode: 423 });
    now += 45_001;
    await expect(concurrency.acquire("project-a", "doc-a", "session-a", "client-instance-0001")).rejects.toMatchObject({ code: "WRITING_OWNER_EXPIRED" });
    const recovered = await concurrency.acquire("project-a", "doc-a", "session-b", "client-instance-0002");
    await expect(concurrency.withOwner("project-a", "doc-a", "session-a", "client-instance-0001", first.leaseToken, async () => "write"))
      .rejects.toBeInstanceOf(WritingConcurrencyError);
    expect(recovered.fencingToken).toBeGreaterThan(first.fencingToken);
  });

  it("expires, scopes, and consumes handoff tickets once", async () => {
    let now = 5_000;
    const concurrency = new WritingConcurrency(() => now);
    const lease = await concurrency.acquire("project-a", "doc-a", "source-session", "source-client-0001");
    const etag = "a".repeat(64);
    const handoff = await concurrency.createTicket("project-a", "doc-a", "source-session", "source-client-0001", lease.leaseToken, etag, etag, "target-client-0001");
    await expect(concurrency.consumeTicket(handoff.ticket, "wrong-client-0001", "target-session", "project-a", "doc-a", etag)).rejects.toMatchObject({ statusCode: 403 });
    await expect(concurrency.consumeTicket(handoff.ticket, "target-client-0001", "target-session", "project-b", "doc-a", etag)).rejects.toMatchObject({ statusCode: 403 });
    await expect(concurrency.consumeTicket(handoff.ticket, "target-client-0001", "target-session", "project-a", "other-doc", etag)).rejects.toMatchObject({ statusCode: 403 });
    await expect(concurrency.consumeTicket(handoff.ticket, "target-client-0001", "target-session", "project-a", "doc-a", "b".repeat(64))).rejects.toMatchObject({ statusCode: 409 });
    const transferred = await concurrency.consumeTicket(handoff.ticket, "target-client-0001", "target-session", "project-a", "doc-a", etag);
    await expect(concurrency.consumeTicket(handoff.ticket, "target-client-0001", "target-session", "project-a", "doc-a", etag)).rejects.toMatchObject({ statusCode: 410 });
    expect(transferred.fencingToken).toBeGreaterThan(lease.fencingToken);

    const next = await concurrency.acquire("project-a", "doc-b", "source-session", "source-client-0002");
    const expiring = await concurrency.createTicket("project-a", "doc-b", "source-session", "source-client-0002", next.leaseToken, etag, etag, "target-client-0002");
    now += 60_001;
    await expect(concurrency.consumeTicket(expiring.ticket, "target-client-0002", "target-session", "project-a", "doc-b", etag)).rejects.toMatchObject({ statusCode: 410 });
  });
});
