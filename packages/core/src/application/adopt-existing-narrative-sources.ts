import type { ProjectAccessMode } from "./production-service.js";

export type ExistingNarrativeSourceReference = {
  identity: string;
  displayName: string;
  relativePath: string;
  status: string;
  canonStatus: string;
  activeCanon: boolean;
  recordKind: "chapter" | "publication_copy";
  ordinal: number;
  canonManifestRelativePath: string;
};

export type ExistingNarrativeSourceAdoptionPreview = {
  detected: number;
  alreadyRegistered: number;
  toAdopt: number;
};

export type ExistingNarrativeSourceAdoptionResult = ExistingNarrativeSourceAdoptionPreview & {
  adopted: number;
  sourceIds: string[];
};

export interface ExistingNarrativeSourceAdoptionPort {
  previewExisting(references: ExistingNarrativeSourceReference[]): Promise<ExistingNarrativeSourceAdoptionPreview>;
  adoptExisting(references: ExistingNarrativeSourceReference[]): Promise<ExistingNarrativeSourceAdoptionResult>;
}

export class ExistingNarrativeSourceAdoptionError extends Error {
  constructor(readonly code: "READ_ONLY", message: string) { super(message); this.name = "ExistingNarrativeSourceAdoptionError"; }
}

/** Registers existing project-relative narrative files as Sources; it does not change Canon or create file copies. */
export class AdoptExistingNarrativeSources {
  constructor(private readonly port: ExistingNarrativeSourceAdoptionPort) {}

  preview(references: ExistingNarrativeSourceReference[]): Promise<ExistingNarrativeSourceAdoptionPreview> {
    return this.port.previewExisting(references);
  }

  execute(references: ExistingNarrativeSourceReference[], mode: ProjectAccessMode): Promise<ExistingNarrativeSourceAdoptionResult> {
    if (mode !== "READ_WRITE") throw new ExistingNarrativeSourceAdoptionError("READ_ONLY", "El registro de capítulos existentes está deshabilitado en solo lectura.");
    return this.port.adoptExisting(references);
  }
}
