/**
 * Field error rendering for forms built with `Field.astro` (errors live in
 * `[data-error-for="<name>"]` elements next to the control).
 *
 * Review N2: a control's original `aria-describedby` (the static hint from
 * Field.astro, if any) is remembered the first time an error is attached
 * and restored on clear - clearing an error must never drop the help text.
 */

const ORIGINAL_DESCRIBED_BY = 'data-original-describedby';

export function setFieldError(form: HTMLElement, name: string, message: string): void {
  const error = form.querySelector<HTMLElement>(`[data-error-for="${name}"]`);
  const control = form.querySelector<HTMLElement>(`[name="${name}"]`);
  if (error) {
    error.textContent = message;
    error.hidden = false;
  }
  if (!control) return;
  control.setAttribute('aria-invalid', 'true');
  if (!error?.id) return;

  // Remember the pre-error description once, then announce hint + error.
  if (!control.hasAttribute(ORIGINAL_DESCRIBED_BY)) {
    control.setAttribute(ORIGINAL_DESCRIBED_BY, control.getAttribute('aria-describedby') ?? '');
  }
  const original = control.getAttribute(ORIGINAL_DESCRIBED_BY) ?? '';
  const ids = new Set(`${original} ${error.id}`.split(/\s+/).filter(Boolean));
  control.setAttribute('aria-describedby', [...ids].join(' '));
}

export function clearFieldErrors(form: HTMLElement): void {
  for (const error of form.querySelectorAll<HTMLElement>('[data-error-for]')) {
    error.textContent = '';
    error.hidden = true;
  }
  for (const control of form.querySelectorAll<HTMLElement>('[name]')) {
    control.removeAttribute('aria-invalid');
    const original = control.getAttribute(ORIGINAL_DESCRIBED_BY);
    if (original === null) continue; // never carried an error: leave markup as-is
    if (original === '') control.removeAttribute('aria-describedby');
    else control.setAttribute('aria-describedby', original);
    control.removeAttribute(ORIGINAL_DESCRIBED_BY);
  }
}

/** Focuses the first control that has an error. */
export function focusFirstError(form: HTMLElement): void {
  const control = form.querySelector<HTMLElement>('[aria-invalid="true"]');
  control?.focus();
}
