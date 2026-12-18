/**
 * Pure form validators shared by every form script (and unit-testable).
 */

export function isEmpty(value: string): boolean {
  return value.trim() === '';
}

/** Pragmatic email check: something@something.tld, no spaces. */
export function isValidEmail(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed === '' || /\s/.test(trimmed)) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed);
}

/** Optional URL: http(s)://host with a dot in the host. Empty is allowed. */
export function isValidUrl(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed === '') return true;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname.includes('.');
}
