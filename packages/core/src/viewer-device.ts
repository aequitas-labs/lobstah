export type ViewerDevice = 'phone' | 'desktop' | 'unknown';

const PHONE_RE = /iPhone|iPad|iPod|Android|Mobile|Windows Phone/i;
const DESKTOP_RE = /Macintosh|Windows NT|X11|CrOS|Linux/;

export function viewerDevice(userAgent = '', mobileHint?: unknown): ViewerDevice {
  if (mobileHint === '?1' || PHONE_RE.test(userAgent)) return 'phone';
  return DESKTOP_RE.test(userAgent) ? 'desktop' : 'unknown';
}
