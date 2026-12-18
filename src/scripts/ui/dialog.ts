/**
 * Native <dialog> helpers. The confirmation dialog markup ships once in
 * BaseLayout (`ConfirmDialog.astro`); page-level form dialogs are plain
 * <dialog> elements with method="dialog" forms (ESC/close handled natively).
 */

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel?: string;
}

/** Opens a dialog by id (no-op if missing or already open). */
export function openDialog(id: string): HTMLDialogElement | null {
  const dialog = document.getElementById(id) as HTMLDialogElement | null;
  if (dialog && !dialog.open) dialog.showModal();
  return dialog;
}

export function closeDialog(id: string): void {
  const dialog = document.getElementById(id) as HTMLDialogElement | null;
  if (dialog?.open) dialog.close();
}

/**
 * Promise-based confirmation. Resolves true only when the user presses the
 * confirm button; ESC, Cancel or backdrop click resolve false.
 */
export function confirmAction(options: ConfirmOptions): Promise<boolean> {
  const dialog = document.getElementById('confirm-dialog') as HTMLDialogElement | null;
  if (!dialog) return Promise.resolve(false);

  const title = dialog.querySelector('#confirm-dialog-title');
  const message = dialog.querySelector('#confirm-dialog-message');
  const accept = dialog.querySelector<HTMLButtonElement>('#confirm-dialog-accept');
  const cancel = dialog.querySelector<HTMLButtonElement>('#confirm-dialog-cancel');

  if (title) title.textContent = options.title;
  if (message) message.textContent = options.message;
  if (accept) accept.textContent = options.confirmLabel;
  if (cancel) cancel.textContent = options.cancelLabel ?? 'Cancel';

  dialog.returnValue = '';
  dialog.showModal();

  return new Promise<boolean>((resolve) => {
    const onClose = (): void => {
      dialog.removeEventListener('close', onClose);
      resolve(dialog.returnValue === 'confirm');
    };
    dialog.addEventListener('close', onClose);
  });
}
