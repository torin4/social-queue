// Small fetch helpers. Every error message names the call that failed and
// includes the platform's own error text, but never the access token.

export class ApiError extends Error {
  constructor(message, { status, body } = {}) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

const redact = (s) => String(s).replace(/(access_token=)[^&\s"]+/g, '$1[redacted]');

export async function request(url, { method = 'GET', headers = {}, body, json, form, label } = {}) {
  const init = { method, headers: { ...headers } };
  if (json !== undefined) {
    init.body = JSON.stringify(json);
    init.headers['Content-Type'] = 'application/json';
  } else if (form !== undefined) {
    init.body = new URLSearchParams(Object.entries(form).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => [k, String(v)]));
  } else if (body !== undefined) {
    init.body = body;
  }
  const res = await fetch(url, init);
  const text = await res.text();
  let data = text;
  try { data = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!res.ok) {
    const detail = typeof data === 'object' && data ? (data.error?.message || data.message || JSON.stringify(data)) : text;
    throw new ApiError(`${label || method + ' ' + redact(url)} failed (${res.status}): ${redact(detail).slice(0, 500)}`, { status: res.status, body: data });
  }
  return { data, headers: res.headers, status: res.status };
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Poll until check() returns a truthy value, or throw after the timeout.
export async function poll(check, { every = 3000, timeout = 120000, what = 'media' } = {}) {
  const end = Date.now() + timeout;
  for (;;) {
    const v = await check();
    if (v) return v;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what} to finish processing`);
    await sleep(every);
  }
}
