/**
 * Toast notifications. The host element lives in BaseLayout
 * (`#toast-host`, aria-live region). Messages are set via textContent -
 * record data never becomes HTML.
 */

export type ToastKind = 'success' | 'error' | 'info';

export function showToast(
  message: string,
  kind: ToastKind = 'info',
  durationMs = 4500,
): void {
  const host = document.getElementById('toast-host');
  if (!host) return;

  const toast = document.createElement('div');
  toast.className = `toast toast-${kind}`;
  toast.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  toast.textContent = message;
  host.appendChild(toast);

  requestAnimationFrame(() => toast.classList.add('visible'));
  window.setTimeout(() => {
    toast.classList.remove('visible');
    window.setTimeout(() => toast.remove(), 260);
  }, durationMs);
}
