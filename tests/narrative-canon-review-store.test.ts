import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openLocalProject } from "../packages/core/src/infrastructure/open-local-project.js";
import { makeFixtureCopy, removeFixtureCopy } from "./helpers.js";
const roots:string[]=[];
afterEach(async () => Promise.all(roots.splice(0).map(removeFixtureCopy)));
describe("M3C narrative canon review store", () => {
    it("extracts, reviews, records a manual fact and preserves human decisions on re-extraction", async () => {
        const root = await makeFixtureCopy(process.cwd());
        roots.push(root);
        const external = await mkdtemp(path.join(os.tmpdir(), "vertoria-m3c-"));
        roots.push(external);
        const sourcePath = path.join(external, "story.txt");
        await writeFile(sourcePath, "Mateo abrió la puerta.\n\nMateo tenía 42 años.\n\nValdora esperaba.\n\nMateo vivía en Valdora.");
        const legacyCanonPath = path.join(root, "canon/manifest.json");
        const legacyCanonBefore = await readFile(legacyCanonPath, "utf8");
        const session = await openLocalProject(root, { mode: "READ_WRITE", clock: () => "2026-10-08T00:00:00.000Z" });
        try {
            const imported = await session.sources.importLocal(sourcePath);
            await session.sources.normalize(imported.source.sourceId);
            await session.discovery.run(session.snapshot);
            let entityState = await session.entities.extract(session.snapshot);
            for (const candidate of entityState.candidates.filter(item => ["Mateo", "Valdora"].includes(item.nameCandidate)))
                await session.entities.review(candidate.candidateId, "ACCEPTED");
            const confirmedEntities = (await session.entities.get(session.snapshot)).extraction!.confirmedEntities;
            expect(confirmedEntities.length).toBeGreaterThanOrEqual(2);
            let extracted = await session.narrativeCanon.extract(session.snapshot);
            const age = extracted.factCandidates.find(item => item.predicate === "AGE")!;
            expect(age.value).toEqual({ type: "NUMBER", value: 42 });
            await session.narrativeCanon.review(age.factCandidateId, "ACCEPT");
            extracted = await session.narrativeCanon.get(session.snapshot).then(result => result.extraction!);
            expect(extracted.confirmedFacts).toHaveLength(1);
            expect(extracted.confirmedFacts[0]).toMatchObject({ status: "EXPLICIT_CANON", reviewStatus: "ACCEPTED", createdBy: "USER" });
            expect(extracted.factCandidates.find(item => item.factCandidateId === age.factCandidateId)?.reviewMetadata).toMatchObject({ actor: "USER", action: "ACCEPT", reviewedAt: "2026-10-08T00:00:00.000Z" });
            await session.narrativeCanon.createManualFact({ subjectEntityId: confirmedEntities.find(entity => entity.displayName === "Mateo")!.entityId, predicate: "OCCUPATION", value: { type: "TEXT", value: "cirujano" } });
            const before = await session.narrativeCanon.get(session.snapshot);
            expect(before.extraction?.confirmedFacts.some(fact => fact.origin === "USER_PROVIDED" && fact.status === "USER_CONFIRMED" && fact.evidenceIds.length === 1)).toBe(true);
            const rerun = await session.narrativeCanon.extract(session.snapshot);
            expect(rerun.confirmedFacts).toHaveLength(2);
            expect(rerun.factCandidates.find(item => item.factCandidateId === age.factCandidateId)?.reviewStatus).toBe("ACCEPTED");
            const reopened = await openLocalProject(root, { mode: "READ_ONLY" });
            try {
                const persisted = await reopened.narrativeCanon.get(reopened.snapshot);
                expect(persisted.status).toBe("READY");
                expect(persisted.extraction?.confirmedFacts).toHaveLength(2);
            }
            finally {
                await reopened.close();
            }
            expect(await readFile(legacyCanonPath, "utf8")).toBe(legacyCanonBefore);
            const sourceManifest = JSON.parse(await readFile(path.join(root, "00_SOURCES/source-manifest.json"), "utf8")) as {sources:{normalization:{normalizedTextRelativePath:string}}[]};
            const normalizedPath = path.join(root, ...sourceManifest.sources[0]!.normalization!.normalizedTextRelativePath!.split("/"));
            await writeFile(normalizedPath, "Cambio de contenido normalizado.");
            expect((await session.narrativeCanon.get(session.snapshot)).status).toBe("STALE");
        }
        finally {
            await session.close();
        }
    });
    it("reports tampered narrative-canon artifacts without overwriting them", async () => {
        const root = await makeFixtureCopy(process.cwd());
        roots.push(root);
        const target = path.join(root, ".studio/narrative-canon/review.json");
        await import("node:fs/promises").then(fs => fs.mkdir(path.dirname(target), { recursive: true }));
        await writeFile(target, "{broken");
        const session = await openLocalProject(root, { mode: "READ_ONLY" });
        try {
            await expect(session.narrativeCanon.get(session.snapshot)).rejects.toMatchObject({ code: "INVALID_NARRATIVE_CANON" });
            expect(await readFile(target, "utf8")).toBe("{broken");
        }
        finally {
            await session.close();
        }
    });
});
describe("M3D Project Bible", () => {
    it("builds only from reviewed inputs, keeps editorial notes separate, and rejects writes in READ_ONLY", async () => {
        const root = await makeFixtureCopy(process.cwd());
        roots.push(root);
        const external = await mkdtemp(path.join(os.tmpdir(), "vertoria-m3d-"));
        roots.push(external);
        const sourcePath = path.join(external, "story.txt");
        await writeFile(sourcePath, "Mateo abrió la puerta.\n\nMateo tenía 42 años.\n\nValdora esperaba.");
        const session = await openLocalProject(root, { mode: "READ_WRITE", clock: () => "2026-10-08T00:00:00.000Z" });
        try {
            const imported = await session.sources.importLocal(sourcePath);
            await session.sources.normalize(imported.source.sourceId);
            const discovery = await session.discovery.run(session.snapshot);
            for (const candidate of discovery.workCandidates)
                await session.discovery.review(candidate.candidateId, "ACCEPTED");
            const extracted = await session.entities.extract(session.snapshot);
            for (const candidate of extracted.candidates.filter(c => ["Mateo", "Valdora"].includes(c.nameCandidate)))
                await session.entities.review(candidate.candidateId, "ACCEPTED");
            const facts = await session.narrativeCanon.extract(session.snapshot);
            const age = facts.factCandidates.find(f => f.predicate === "AGE")!;
            if (age) {
                const pendingBible = await session.projectBible.build(session.snapshot, "READ_WRITE");
                expect(pendingBible.status).toBe("PARTIAL");
                expect((await session.projectBible.get(session.snapshot)).status).toBe("PARTIAL");
                expect(pendingBible.entityEntries.find(e => e.displayName === "Mateo")?.confirmedFacts).toHaveLength(0);
                expect(pendingBible.statistics.pendingFactReviews).toBeGreaterThan(0);
                const effectiveEntities = (await session.entities.get(session.snapshot)).extraction!;
                const pendingEntityCount = effectiveEntities.candidates.filter(item => item.reviewStatus === "UNREVIEWED").length;
                expect(pendingBible.statistics.pendingEntityReviews).toBe(pendingEntityCount);
                expect(pendingBible.issues.filter(issue => issue.kind === "ENTITY_REVIEW")).toHaveLength(pendingEntityCount ? 1 : 0);
                expect(pendingBible.statistics.pendingEntityAmbiguities).toBe(effectiveEntities.ambiguities.filter(item => item.reviewStatus === "UNREVIEWED").length);
                await session.narrativeCanon.review(age.factCandidateId, "ACCEPT");
            }
            const note = await session.projectBible.createNote("READ_WRITE", { scope: "PROJECT", text: "Revisar cronología en edición." });
            const bible = await session.projectBible.build(session.snapshot, "READ_WRITE");
            expect(bible.entityEntries.some(e => e.displayName === "Mateo")).toBe(true);
            expect(bible.entityEntries.find(e => e.displayName === "Mateo")?.confirmedFacts).toHaveLength(1);
            expect(bible.works.every(w => w.workId !== session.snapshot.metadata.projectId)).toBe(true);
            const notesBefore = await session.projectBible.get(session.snapshot);
            expect(notesBefore.notes.notes).toHaveLength(1);
            await session.projectBible.build(session.snapshot, "READ_WRITE");
            expect((await session.projectBible.get(session.snapshot)).notes.notes[0]?.noteId).toBe(note.noteId);
            const readOnly = await openLocalProject(root, { mode: "READ_ONLY" });
            try {
                expect((await readOnly.projectBible.get(readOnly.snapshot)).status).toBe("READY");
                await expect(readOnly.projectBible.build(readOnly.snapshot, "READ_ONLY")).rejects.toMatchObject({ code: "READ_ONLY" });
                await expect(readOnly.projectBible.createNote("READ_ONLY", { scope: "PROJECT", text: "No." })).rejects.toMatchObject({ code: "READ_ONLY" });
            }
            finally {
                await readOnly.close();
            }
            await session.projectBible.updateNote("READ_WRITE", note.noteId, "Nota editada.");
            expect((await session.projectBible.get(session.snapshot)).notes.notes[0]?.text).toBe("Nota editada.");
            await session.projectBible.deleteNote("READ_WRITE", note.noteId);
            expect((await session.projectBible.get(session.snapshot)).notes.notes).toHaveLength(0);
            const sourceManifest = JSON.parse(await readFile(path.join(root, "00_SOURCES/source-manifest.json"), "utf8")) as {sources:{normalization:{normalizedTextRelativePath:string}}[]};
            const normalizedPath = path.join(root, ...sourceManifest.sources[0]!.normalization!.normalizedTextRelativePath!.split("/"));
            await writeFile(normalizedPath, "El texto cambió después de generar la Biblia.");
            expect((await session.projectBible.get(session.snapshot)).status).toBe("STALE");
        }
        finally {
            await session.close();
        }
    });
});
