import { downloadLocalRecoveryBackup, readLocalRecoveryBackup, type LocalRecoveryBackup } from "./local-recovery-backup.js";

export function bindRescueDraftDownload(options: {
  button: HTMLButtonElement;
  status: HTMLElement;
  read?: () => Promise<LocalRecoveryBackup | null>;
  download?: (backup: LocalRecoveryBackup, fileName: string) => void;
  now?: () => Date;
}): () => void {
  const read = options.read ?? readLocalRecoveryBackup;
  const download = options.download ?? downloadLocalRecoveryBackup;
  const now = options.now ?? (() => new Date());
  const click = async () => {
    options.button.disabled = true;
    options.status.textContent = "Consultando el almacén local en modo de solo lectura…";
    try {
      const backup = await read();
      if (!backup) {
        options.status.textContent = "No se encontró un snapshot de recuperación. No se modificó el almacén.";
        return;
      }
      const stamp = now().toISOString().replace(/[:.]/g, "-");
      const fileName = `rescate-casual-docs-${stamp}.docx`;
      download(backup, fileName);
      options.status.textContent = `Copia descargada: ${fileName}. El snapshot original permanece en el almacén y no se aplicó a ningún documento.`;
    } catch (error) {
      options.status.textContent = error instanceof Error ? error.message : "No se pudo validar el snapshot; no se modificó el almacén.";
    } finally {
      options.button.disabled = false;
    }
  };
  options.button.addEventListener("click", click);
  return () => options.button.removeEventListener("click", click);
}
