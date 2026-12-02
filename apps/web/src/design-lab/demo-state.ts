export type DemoKind = "PERSONAJE" | "LOCACIÓN" | "OBJETO" | "REFERENCIA";
export type DemoResource = {
  id: string;
  name: string;
  kind: DemoKind;
  status: "DEMO ACTIVO" | "DEMO HISTÓRICO";
  aspect: "9:16" | "16:9" | "1:1";
  src: string;
};

type Scene = { sky: string; glow: string; dark: string; accent: string; form: string };
const scenes = [
  { sky: "#183b59", glow: "#f7b56a", dark: "#101a30", accent: "#f2d2aa", form: "city" },
  { sky: "#493f6b", glow: "#e7a46d", dark: "#1a1930", accent: "#c8afed", form: "portrait" },
  { sky: "#173e51", glow: "#eab064", dark: "#102531", accent: "#b5d9db", form: "landscape" },
  { sky: "#513b4b", glow: "#f1ae73", dark: "#211b2b", accent: "#f2d8ae", form: "interior" },
  { sky: "#324c56", glow: "#ddbd83", dark: "#182129", accent: "#c3d2c8", form: "object" },
  { sky: "#443f67", glow: "#eec395", dark: "#1c1d34", accent: "#e4c9eb", form: "arches" },
  { sky: "#33465d", glow: "#f4a36a", dark: "#1b2638", accent: "#d7c8a4", form: "road" },
  { sky: "#524b5f", glow: "#e4b27e", dark: "#22212d", accent: "#e6d6bc", form: "portrait" },
  { sky: "#233e51", glow: "#f4ba70", dark: "#121f2b", accent: "#c4b4a2", form: "interior" },
] as const satisfies readonly Scene[];

function drawing(form: string, color: string, dark: string): string {
  switch (form) {
    case "city": return `<path d="M0 395h75V270h45v-80h42v205h45V245h53v-91h48v241h48V208h55v187h49V264h51v131h89v245H0Z" fill="${dark}"/><path d="M8 400h590" stroke="${color}" stroke-width="3" opacity=".5"/>`;
    case "portrait": return `<path d="M135 640q10-174 97-222l31-20 83 2 40 23q83 61 85 217Z" fill="${dark}"/><ellipse cx="305" cy="290" rx="95" ry="132" fill="${color}"/><path d="M209 281q-21-129 92-143 141-6 109 156-39-50-54-85-46 73-147 72Z" fill="${dark}"/><path d="M271 357q39 25 75-2" fill="none" stroke="${dark}" stroke-width="6" opacity=".5"/>`;
    case "landscape": return `<path d="M0 425 128 235l102 131 90-199 135 216 74-84 71 123v218H0Z" fill="${dark}"/><path d="M0 499q145-60 300-8t300-12v161H0Z" fill="${color}" opacity=".36"/>`;
    case "interior": return `<path d="M35 40h530v600H35z" fill="${dark}" opacity=".55"/><path d="M355 72h170v360H355z" fill="${color}" opacity=".6"/><path d="M370 85v340m75-340v340M355 242h170" stroke="${dark}" stroke-width="12"/><path d="M60 445h285v195H60z" fill="${dark}"/><path d="M90 425h230v40H90z" fill="${color}"/><path d="M0 600h600" stroke="${color}" stroke-width="9"/>`;
    case "object": return `<ellipse cx="300" cy="490" rx="210" ry="44" fill="${dark}"/><path d="M190 425q-9-160 110-160t110 160q-109 80-220 0Z" fill="${color}"/><ellipse cx="300" cy="270" rx="75" ry="85" fill="none" stroke="${dark}" stroke-width="27"/><circle cx="300" cy="390" r="42" fill="${dark}" opacity=".4"/>`;
    case "arches": return `<path d="M35 640V226Q35 65 157 65t122 161v414m42 0V226Q321 65 443 65t122 161v414" fill="none" stroke="${dark}" stroke-width="44"/><path d="M50 640h500" stroke="${color}" stroke-width="18"/>`;
    default: return `<path d="M0 380 160 330 305 400 445 290l155 80v270H0Z" fill="${dark}"/><path d="M290 640 350 420 405 420 470 640" fill="${color}" opacity=".6"/>`;
  }
}

function demoIllustration(scene: Scene, aspect: DemoResource["aspect"]): string {
  const viewBox = aspect === "9:16" ? "120 0 360 640" : aspect === "16:9" ? "0 135 600 337.5" : "0 20 600 600";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}"><defs><linearGradient id="sky" x2=".3" y2="1"><stop stop-color="${scene.sky}"/><stop offset="1" stop-color="${scene.glow}"/></linearGradient><radialGradient id="sun"><stop stop-color="${scene.glow}" stop-opacity=".95"/><stop offset="1" stop-color="${scene.glow}" stop-opacity="0"/></radialGradient></defs><path fill="url(#sky)" d="M0 0h600v640H0z"/><circle cx="440" cy="172" r="220" fill="url(#sun)"/>${drawing(scene.form, scene.accent, scene.dark)}<path fill="${scene.dark}" opacity=".28" d="M0 580h600v60H0z"/></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export const demoResources: DemoResource[] = [
  { id: "DEMO_FRAME_01", name: "Luz de la ciudad", kind: "REFERENCIA", status: "DEMO HISTÓRICO", aspect: "16:9", src: demoIllustration(scenes[0], "16:9") },
  { id: "DEMO_CHAR_01", name: "Retrato violeta", kind: "PERSONAJE", status: "DEMO ACTIVO", aspect: "9:16", src: demoIllustration(scenes[1], "9:16") },
  { id: "DEMO_LOC_01", name: "Valle del amanecer", kind: "LOCACIÓN", status: "DEMO ACTIVO", aspect: "16:9", src: demoIllustration(scenes[2], "16:9") },
  { id: "DEMO_FRAME_02", name: "Ventana cálida", kind: "REFERENCIA", status: "DEMO HISTÓRICO", aspect: "9:16", src: demoIllustration(scenes[3], "9:16") },
  { id: "DEMO_PROP_01", name: "Pieza circular", kind: "OBJETO", status: "DEMO ACTIVO", aspect: "1:1", src: demoIllustration(scenes[4], "1:1") },
  { id: "DEMO_LOC_02", name: "Arcos en penumbra", kind: "LOCACIÓN", status: "DEMO HISTÓRICO", aspect: "16:9", src: demoIllustration(scenes[5], "16:9") },
  { id: "DEMO_LOC_03", name: "Camino al horizonte", kind: "LOCACIÓN", status: "DEMO ACTIVO", aspect: "16:9", src: demoIllustration(scenes[6], "16:9") },
  { id: "DEMO_CHAR_02", name: "Retrato ámbar", kind: "PERSONAJE", status: "DEMO ACTIVO", aspect: "9:16", src: demoIllustration(scenes[7], "9:16") },
  { id: "DEMO_FRAME_03", name: "Interior al atardecer", kind: "REFERENCIA", status: "DEMO HISTÓRICO", aspect: "16:9", src: demoIllustration(scenes[8], "16:9") },
];
