import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App.js";
import ProductionV3Prototype from "./design-lab/ProductionV3Prototype.js";
import { resolveApplicationRoute } from "./design-lab/route-gate.js";
import "./styles.css";
import "./theme.css";
import "@casualoffice/docs/styles.css";
import "./writing-workspace.css";
import "./branding.css";
import "./production-v3-integration.css";
import "./design-lab/production-v3d.css";
import "./design-lab/production-v3-brand.css";

// The explicit design-lab build can be served by the local app on :4780.
// This keeps the existing tab's sessionStorage and never enables the route in a normal build.
const localDesignLabBuild = import.meta.env.MODE === "design-lab" && window.location.hostname === "127.0.0.1";
const applicationRoute = resolveApplicationRoute(window.location.pathname, import.meta.env.DEV || localDesignLabBuild, import.meta.env.VITE_ENABLE_PRODUCTION_V3);
const root = createRoot(document.getElementById("root")!);

if (applicationRoute === "production-v3") {
  root.render(<StrictMode><ProductionV3Prototype /></StrictMode>);
} else if (applicationRoute === "design-lab-unavailable") {
  root.render(<StrictMode><main className="design-lab-unavailable"><div><p>VERTORIA · LABORATORIO LOCAL</p><h1>Production Workspace V3 no está disponible en este build.</h1><p>Abre el laboratorio con el build local design-lab. La Producción principal no se ha sustituido.</p><a href="/">Volver a Vertoria</a></div></main></StrictMode>);
} else {
  root.render(<StrictMode><App /></StrictMode>);
}
