export interface AndroidAppIdentity {
  package: string;
  fingerprints: string[];
}

const ANDROID_PACKAGE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;
const SHA256_FINGERPRINT = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;
const APPLE_APP_ID = /^[A-Z0-9]{10}\.[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;

export const APP_LINK_COMPONENTS: readonly Record<string, string>[] = [
  { '/': '/app-auth/return' },
  { '/': '/passkey' },
  { '/': '/device' },
  { '/': '/report/*' },
  { '/': '/', '#': 'card/*' },
];

function configuredList(value: string | undefined): unknown[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function androidAppIdentities(value: string | undefined): AndroidAppIdentity[] {
  return configuredList(value).flatMap((entry): AndroidAppIdentity[] => {
    if (!entry || typeof entry !== 'object') return [];
    const { package: name, fingerprints } = entry as Record<string, unknown>;
    if (typeof name !== 'string' || !ANDROID_PACKAGE.test(name) || !Array.isArray(fingerprints)) return [];
    const valid = fingerprints.filter((print): print is string => typeof print === 'string' && SHA256_FINGERPRINT.test(print));
    return valid.length ? [{ package: name, fingerprints: valid }] : [];
  });
}

export function appleAppIds(value: string | undefined): string[] {
  return configuredList(value).filter((id): id is string => typeof id === 'string' && APPLE_APP_ID.test(id));
}

const ASSOCIATION_HEADERS: Record<string, string> = { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=300', 'X-Content-Type-Options': 'nosniff' };

export function appAssociation(pathname: string, env: Env): Response | undefined {
  if (pathname === '/.well-known/assetlinks.json') {
    const statements = androidAppIdentities(env.ANDROID_APP_IDENTITIES).map((app) => ({
      relation: ['delegate_permission/common.handle_all_urls', 'delegate_permission/common.get_login_creds'],
      target: { namespace: 'android_app', package_name: app.package, sha256_cert_fingerprints: app.fingerprints },
    }));
    return new Response(JSON.stringify(statements), { headers: ASSOCIATION_HEADERS });
  }
  if (pathname === '/.well-known/apple-app-site-association') {
    const apps = appleAppIds(env.APPLE_APP_IDS);
    return new Response(JSON.stringify({
      applinks: { details: apps.length ? [{ appIDs: apps, components: APP_LINK_COMPONENTS }] : [] },
      webcredentials: { apps },
    }), { headers: ASSOCIATION_HEADERS });
  }
  return undefined;
}
