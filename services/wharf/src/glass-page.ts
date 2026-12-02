import { GLASS_CSS, GLASS_SCRIPT } from './glass-page.generated.js';
import { GLASS_INSTALL_HEAD } from './glass-install.js';

export type SessionHint = 'in' | 'out' | 'denied';

export const GLASS_IMAGE_HOSTS: readonly string[] = [
  'https://avatars.githubusercontent.com',
  'https://raw.githubusercontent.com',
  'https://user-images.githubusercontent.com',
  'https://github.com',
  'https://private-user-images.githubusercontent.com',
  'https://camo.githubusercontent.com',
];

export function glassPage(session?: SessionHint): Response {
  const nonce = crypto.randomUUID();
  const hint = session ? `<meta name="lobstah-session" content="${session}">` : '';
  const imageSources = ["'self'", 'blob:', 'data:', ...GLASS_IMAGE_HOSTS].join(' ');
  return new Response(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>lobstah spyglass</title>${hint}${GLASS_INSTALL_HEAD}<style nonce="${nonce}">${GLASS_CSS}</style></head><body><script nonce="${nonce}">${GLASS_SCRIPT}</script></body></html>`, {
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; img-src ${imageSources}; connect-src 'self' http://127.0.0.1:*; manifest-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'` },
  });
}
