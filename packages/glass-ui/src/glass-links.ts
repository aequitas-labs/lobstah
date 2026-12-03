export type LinkPart = string | { url: string };

const START = /https?:\/\//iy;
const STOP = /[\s<>"'`\u0000-\u001f\u007f]/;
const TRAILING = /[.,;:!?*]/;
const CLOSERS: Record<string, string> = { ')': '(', ']': '[', '}': '{' };

export function urlAt(s: string, i: number): string | undefined {
  START.lastIndex = i;
  if (!START.test(s)) return undefined;
  if (i > 0 && /[\p{L}\p{N}_]/u.test(s[i - 1]!)) return undefined;
  let end = START.lastIndex;
  while (end < s.length && !STOP.test(s[end]!)) end++;
  let url = s.slice(i, end);
  for (;;) {
    const last = url[url.length - 1]!;
    if (TRAILING.test(last)) url = url.slice(0, -1);
    else if (CLOSERS[last] && count(url, CLOSERS[last]!) < count(url, last)) url = url.slice(0, -1);
    else break;
  }
  return safeUrl(url) ? url : undefined;
}

const count = (s: string, ch: string) => s.split(ch).length - 1;

export function safeUrl(url: string): string | undefined {
  if (!/^https?:\/\/[^/?#\s]/i.test(url)) return undefined;
  try {
    const u = new URL(url);
    return (u.protocol === 'http:' || u.protocol === 'https:') && u.host ? url : undefined;
  } catch {
    return undefined;
  }
}

export function linkParts(text: string): LinkPart[] {
  const out: LinkPart[] = [];
  let plain = '';
  for (let i = 0; i < text.length; ) {
    const ch = text[i]!;
    if (ch === '`') {
      const run = /^`+/.exec(text.slice(i))![0];
      const end = text.indexOf(run, i + run.length);
      const stop = end < 0 ? i + run.length : end + run.length;
      plain += text.slice(i, stop);
      i = stop;
      continue;
    }
    if (ch === 'h' || ch === 'H') {
      const url = urlAt(text, i);
      if (url) {
        if (plain) out.push(plain);
        plain = '';
        out.push({ url });
        i += url.length;
        continue;
      }
    }
    plain += ch;
    i++;
  }
  if (plain) out.push(plain);
  return out;
}

export function isExternalHref(href: string, origin: string): boolean {
  let url: URL;
  try {
    url = new URL(href, origin);
  } catch {
    return false;
  }
  return (url.protocol === 'http:' || url.protocol === 'https:') && url.origin !== new URL(origin).origin;
}
