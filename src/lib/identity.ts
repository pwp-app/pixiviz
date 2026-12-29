export type Role = 'user' | 'admin';
export type EraseTarget = 'account' | 'library';

// Mailbox identifiers are case-insensitive on Pixiviz. No provider-specific
// transformations (such as removing dots or plus tags) are applied.
export function normalizeEmail(input: unknown) {
  if (typeof input !== 'string' || /[\x00-\x1f\x7f]/.test(input)) return '';
  const email = input.trim().toLowerCase();
  const [name, domain, extra] = email.split('@');
  if (
    !name ||
    !domain ||
    extra !== undefined ||
    name.length > 64 ||
    email.length > 254 ||
    !/^[a-z0-9_%+.'-]+$/.test(name) ||
    name.startsWith('.') ||
    name.endsWith('.') ||
    name.includes('..')
  )
    return '';
  const labels = domain.split('.');
  if (labels.length < 2 || !labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)))
    return '';
  return email;
}
