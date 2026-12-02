import { z } from "zod";

export const NarrativeTimelineAppearanceSchema = z.object({
  appearanceId: z.string().uuid(),
  workId: z.string().trim().min(1).max(200).optional(),
  order: z.number().int().nonnegative(),
  positionLabel: z.string().trim().max(300).optional(),
}).strict();

export const NarrativeTimelineEntryBaseSchema = z.object({
  eventId: z.string().uuid(), projectId: z.string().min(1),
  title: z.string().trim().min(1).max(240), description: z.string().max(10000).optional(),
  eventIdentityId: z.string().uuid().optional(), participantIdentityIds: z.array(z.string().uuid()).max(100).default([]), placeIdentityIds: z.array(z.string().uuid()).max(100).default([]),
  chronologicalOrder: z.number().int(), temporalKind: z.enum(["EXACT", "APPROXIMATE", "PERIOD", "ERA", "RELATIVE", "UNKNOWN"]).default("UNKNOWN"),
  temporalLabel: z.string().trim().max(300).optional(), periodLabel: z.string().trim().max(300).optional(),
  appearances: z.array(NarrativeTimelineAppearanceSchema).max(200).default([]),
  provenance: z.array(z.string().trim().min(1).max(500)).max(50).default([]),
  editorialStatus: z.enum(["DRAFT", "REVIEWED", "ACCEPTED_EDITORIALLY"]).default("DRAFT"),
  revision: z.number().int().positive(), createdAt: z.string().datetime(), updatedAt: z.string().datetime(),
  history: z.array(z.object({ revision: z.number().int().positive(), changedAt: z.string().datetime(), summary: z.string().min(1).max(300) }).strict()).min(1).max(100),
}).strict();

export const NarrativeTimelineEntrySchema = NarrativeTimelineEntryBaseSchema.superRefine((entry, context) => {
  const appearances = new Set<string>();
  for (const appearance of entry.appearances) {
    if (appearances.has(appearance.appearanceId)) context.addIssue({ code: "custom", message: "Duplicate appearanceId" });
    appearances.add(appearance.appearanceId);
  }
  if (new Set(entry.participantIdentityIds).size !== entry.participantIdentityIds.length || new Set(entry.placeIdentityIds).size !== entry.placeIdentityIds.length) context.addIssue({ code: "custom", message: "Identity references must be unique" });
});

export const NarrativeTimelineInputSchema = NarrativeTimelineEntryBaseSchema.omit({ eventId: true, projectId: true, revision: true, createdAt: true, updatedAt: true, history: true });
export const NarrativeTimelinePatchSchema = z.object({
  title: z.string().trim().min(1).max(240).optional(), description: z.string().max(10000).optional(), eventIdentityId: z.string().uuid().optional(), participantIdentityIds: z.array(z.string().uuid()).max(100).optional(), placeIdentityIds: z.array(z.string().uuid()).max(100).optional(),
  chronologicalOrder: z.number().int().optional(), temporalKind: z.enum(["EXACT", "APPROXIMATE", "PERIOD", "ERA", "RELATIVE", "UNKNOWN"]).optional(), temporalLabel: z.string().trim().max(300).optional(), periodLabel: z.string().trim().max(300).optional(), appearances: z.array(NarrativeTimelineAppearanceSchema).max(200).optional(), provenance: z.array(z.string().trim().min(1).max(500)).max(50).optional(), editorialStatus: z.enum(["DRAFT", "REVIEWED", "ACCEPTED_EDITORIALLY"]).optional(),
}).strict();

export const NarrativeTimelineSchema = z.object({ schemaVersion: z.literal("1"), projectId: z.string().min(1), entries: z.array(NarrativeTimelineEntrySchema) }).strict().superRefine((timeline, context) => {
  const ids = new Set<string>();
  for (const entry of timeline.entries) {
    if (entry.projectId !== timeline.projectId || ids.has(entry.eventId)) context.addIssue({ code: "custom", message: "Timeline project mismatch or duplicate event ID" });
    ids.add(entry.eventId);
  }
});

export type NarrativeTimelineEntry = z.infer<typeof NarrativeTimelineEntrySchema>;
export type NarrativeTimeline = z.infer<typeof NarrativeTimelineSchema>;
