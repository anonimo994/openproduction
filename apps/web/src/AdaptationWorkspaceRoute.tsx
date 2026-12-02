import { lazy, Suspense } from "react";
import type { Mode, VertoriaApi } from "./api.js";

const AdaptationStrategyWorkspace = lazy(() =>
  import("./AdaptationStrategyWorkspace.js").then((module) => ({ default: module.AdaptationStrategyWorkspace })),
);

export type AdaptationHandoff = { workId: string; workTitle: string; strategyId: string; editorialWorkId?: string };

type Props = { sessionId: string; mode: Mode; api: VertoriaApi; onOpenCanon: () => void; onOpenProduction?: (handoff: AdaptationHandoff) => void; initialWorkId?: string };

export function AdaptationWorkspaceRoute(props: Props) {
  return (
    <Suspense fallback={<div className="surface-card" role="status" aria-live="polite">{"Abriendo Adaptaci\u00f3n\u2026"}</div>}>
      <AdaptationStrategyWorkspace {...props} />
    </Suspense>
  );
}
