// The two small pages outside the app: sign-in, and the TV's pairing code.
const escape = value =>
  String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

const layout = (title, body) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(title)}</title><link rel="icon" type="image/png" href="/icons/icon-192.png">
<link rel="manifest" href="/manifest.webmanifest"><link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">
<link rel="stylesheet" href="/pages.css"></head><body><main>${body}</main></body></html>`;

export const signInPage = (message = '', to = '') =>
  layout(
    'Sign in · Family Hub',
    `<h1>Family Hub</h1><p>Sign in with the Google account your household added.</p>
${message ? `<p class="message" role="alert">${escape(message)}</p>` : ''}
<a class="primary" href="/auth/google${to && `?for=${to}`}">Sign in with Google</a>
<a class="secondary" href="/tv">This is a TV</a>`,
  );

export const connectErrorPage = (name, retry, message) =>
  layout(
    `${name} not connected · Family Hub`,
    `<h1>${escape(name)} not connected</h1><p class="message" role="alert">${escape(message)}</p>
<a class="primary" href="${escape(retry)}">Try again</a>
<a class="secondary" href="/">Back to Family Hub</a>`,
  );

export const tvPage = origin =>
  layout(
    'Connect this TV · Family Hub',
    `<h1>Connect this TV</h1><p id="code" class="code" aria-live="polite">········</p>
<ol><li>On your phone, open Family Hub at <b>${escape(new URL(origin).host)}</b>.</li>
<li>Go to <b>Settings</b>, then <b>Devices</b>.</li><li>Type this code under <b>Add a TV</b>.</li></ol>
<p id="status" role="status">Getting a code…</p><script src="/tv.js"></script>`,
  );
