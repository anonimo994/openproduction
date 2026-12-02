import "./rescate-borrador.css";
import { bindRescueDraftDownload } from "./rescue-draft-controller.js";

const button = document.querySelector<HTMLButtonElement>("#download-recovery");
const status = document.querySelector<HTMLElement>("#rescue-status");
if (button && status) bindRescueDraftDownload({ button, status });
