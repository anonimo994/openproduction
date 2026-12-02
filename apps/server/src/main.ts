import { createVertoriaServer } from "./server.js";
import { assertWindowsDirectoryPickerHelperAvailable, WindowsFolderPickerError } from "./local-directory-picker.js";

const log = (event: string) => process.stdout.write(`[vertoria] ${event}\n`);
const app = createVertoriaServer({ log });

try {
  await assertWindowsDirectoryPickerHelperAvailable();
  await app.listen();
  process.stdout.write(`[vertoria] listening on http://${app.host}:${app.port}\n`);
} catch (error) {
  if (error instanceof WindowsFolderPickerError) {
    process.stderr.write(`[vertoria] ${error.message}\n`);
    process.exitCode = 1;
  } else {
  const address = `http://${app.host}:${app.port}`;
  process.stderr.write(`[vertoria] Could not start on ${address}. The canonical port may already be in use. Check ${address}/health and stop or reuse the existing Vertoria instance; no alternate port was selected.\n`);
  process.exitCode = 1;
  }
}

const stop = () => {
  void app.close().finally(() => { process.exitCode = 0; });
};
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
