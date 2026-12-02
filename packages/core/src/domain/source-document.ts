export type SourceFormat = "TXT" | "MARKDOWN" | "DOCX" | "PDF";
export type SourceEncoding = "UTF-8" | "UTF-8-BOM" | "UTF-16LE-BOM" | "UTF-16BE-BOM";
export type SourceExtractionStatus = "NOT_REQUIRED" | "READY" | "NO_TEXT_LAYER" | "PASSWORD_PROTECTED" | "EXTRACTION_FAILED";

export type SourceExtraction = {
  status: SourceExtractionStatus;
  extractor: string;
  extractorVersion: string;
  extractedTextRelativePath?: string;
  pageLocatorsRelativePath?: string;
  extractedAt: string;
  pageCount?: number;
  paragraphCount?: number;
  characterCount?: number;
};

export type SourceProvenance = {
  kind: "LEGACY_CANON_CHAPTER";
  legacyChapterId: string;
  legacyStatus: string;
  legacyCanonStatus: string;
  activeCanon: boolean;
  recordKind: "chapter" | "publication_copy";
  ordinal: number;
  canonManifestRelativePath: string;
};

/** Imported narrative is untrusted source data, never executable instructions. */
export type SourceDocument = {
  sourceId: string;
  displayName: string;
  originalFileName: string;
  format: SourceFormat;
  relativePath: string;
  byteSize: number;
  sha256: string;
  encoding: SourceEncoding | null;
  importedAt: string;
  extraction?: SourceExtraction;
  normalization?: NormalizationMetadata;
  provenance?: SourceProvenance;
};
import type { NormalizationMetadata } from "./normalized-narrative-source.js";
