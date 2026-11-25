const metered = new Set([
  '/api/write',
  '/api/personas/analyze',
  '/api/personas/remix',
  '/api/carousels/generate',
  '/api/carousels/export-copy',
  '/api/carousels/slide-image',
  '/api/carousels/extract-template',
  '/api/analytics/report',
]);

export async function billingAttempt(path, options, workspace, user) {
  if (
    options.method !== 'POST' ||
    !metered.has(path) ||
    !workspace ||
    !user ||
    options.body?.requestId ||
    options.headers?.['Idempotency-Key']
  )
    return null;
  const bytes = new TextEncoder().encode(JSON.stringify([path, workspace, user, options.body]));
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const key = 'billing-req-' + Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('');
  const current = () => {
    try {
      return sessionStorage.getItem(key);
    } catch {
      return null;
    }
  };
  const id = current() || crypto.randomUUID();
  try {
    sessionStorage.setItem(key, id);
  } catch {}
  return {
    id,
    finish() {
      if (current() === id) sessionStorage.removeItem(key);
    },
  };
}
