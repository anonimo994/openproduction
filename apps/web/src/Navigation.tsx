import type { ReactNode, SVGProps } from "react";

export type NavigationId = "overview" | "canon" | "assets" | "voices" | "production" | "sources" | "discovery" | "entities" | "bible" | "adaptation" | "writing";
export type NavigationIconName = "dashboard" | "book" | "images" | "mic" | "clapperboard" | "files" | "search" | "network" | "library" | "wand" | "writing" | "power";
export type NavigationAreaId = "history" | "library" | "production";

export const navigationAreas: { id: NavigationAreaId; label: string; icon: NavigationIconName; children: NavigationId[] }[] = [
  { id: "history", label: "Historia", icon: "book", children: ["sources", "discovery", "entities", "canon", "bible", "adaptation", "writing"] },
  { id: "library", label: "Biblioteca", icon: "images", children: ["assets", "voices"] },
  { id: "production", label: "Producción", icon: "clapperboard", children: ["production"] },
];

export const pendingNavigationAreas: { id: "world" | "settings"; label: string; icon: NavigationIconName; description: string }[] = [
  { id: "world", label: "Mundo", icon: "network", description: "Pendiente de implementación" },
  { id: "settings", label: "Configuración", icon: "wand", description: "Pendiente de implementación" },
];

export function navigationAreaForView(view: NavigationId): NavigationAreaId | undefined {
  return navigationAreas.find((area) => area.children.includes(view))?.id;
}

export const navigationItems: { id: NavigationId; label: string; icon: NavigationIconName }[] = [
  { id: "overview", label: "Resumen", icon: "dashboard" },
  { id: "canon", label: "Canon", icon: "book" },
  { id: "assets", label: "Recursos visuales", icon: "images" },
  { id: "voices", label: "Voces", icon: "mic" },
  { id: "production", label: "Producción", icon: "clapperboard" },
  { id: "sources", label: "Fuentes", icon: "files" },
  { id: "discovery", label: "Descubrimiento", icon: "search" },
  { id: "entities", label: "Entidades", icon: "network" },
  { id: "bible", label: "Biblia", icon: "library" },
  { id: "writing", label: "Escritura", icon: "writing" },
  { id: "adaptation", label: "Adaptación", icon: "wand" },
];

const iconShapes: Record<NavigationIconName, ReactNode> = {
  dashboard: <><rect x="3" y="3" width="8" height="8" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="11" width="7" height="10" rx="1"/><rect x="3" y="14" width="8" height="7" rx="1"/></>,
  book: <><path d="M12 7v14"/><path d="M3 18V5.5A2.5 2.5 0 0 1 5.5 3H12v18H5.5A2.5 2.5 0 0 1 3 18Z"/><path d="M21 18V5.5A2.5 2.5 0 0 0 18.5 3H12"/><path d="M6 7h3M6 11h3M15 7h3M15 11h3"/></>,
  images: <><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/><path d="m13 19 3-3 5 5"/></>,
  mic: <><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M8 22h8"/></>,
  clapperboard: <><path d="M4 3h16l2 5H2l2-5Z"/><path d="M2 8h20v13H2z"/><path d="m8 3 2 5m4-5 2 5M7 13v4m5-4v4m5-4v4"/></>,
  files: <><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h8"/><path d="M2 6v14"/></>,
  search: <><circle cx="10.8" cy="10.8" r="7.3"/><path d="m16.2 16.2 4.3 4.3"/></>,
  network: <><circle cx="12" cy="5" r="2.5"/><circle cx="5" cy="18" r="2.5"/><circle cx="19" cy="18" r="2.5"/><path d="m10.8 7.1-4.6 8.8m7-8.8 4.6 8.8M7.5 18h9"/></>,
  library: <><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2Z"/><path d="M8 6h8M8 10h8M8 14h5"/></>,
  wand: <><path d="m15 4 5 5M4 20 17 7"/><path d="m13 6 2-2m5 10 2-2M4 4v3M2.5 5.5h3M19 20v-3m-1.5 1.5h3"/></>,
  writing: <><path d="M4 20h4l11-11a2.1 2.1 0 0 0-4-4L4 16v4Z"/><path d="m13.5 6.5 4 4M12 20h8"/></>,
  power: <><path d="M12 2v10"/><path d="M18.4 5.6a8 8 0 1 1-12.8 0"/></>,
};

export function NavigationIcon({ name, ...props }: SVGProps<SVGSVGElement> & { name: NavigationIconName }) {
  return <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" {...props}>{iconShapes[name]}</svg>;
}
