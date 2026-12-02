export function isProductionV3RouteEnabled(pathname: string, isDevelopment: boolean, flag: string | undefined): boolean {
  return isDevelopment && flag === "true" && pathname === "/design-lab/production-v3";
}

export type ApplicationRoute = "app" | "production-v3" | "design-lab-unavailable";

export function resolveApplicationRoute(pathname: string, isDevelopment: boolean, flag: string | undefined): ApplicationRoute {
  if (pathname !== "/design-lab/production-v3") return "app";
  return isProductionV3RouteEnabled(pathname, isDevelopment, flag) ? "production-v3" : "design-lab-unavailable";
}

export type ProductionWorkspaceMode = "v3" | "v2";

export function resolveProductionWorkspaceMode(search: string): ProductionWorkspaceMode {
  return new URLSearchParams(search).get("production") === "v2" ? "v2" : "v3";
}

export function productionWorkspaceSearch(search: string, mode: ProductionWorkspaceMode): string {
  const params = new URLSearchParams(search);
  if (mode === "v2") params.set("production", "v2");
  else params.delete("production");
  const value = params.toString();
  return value ? `?${value}` : "";
}
