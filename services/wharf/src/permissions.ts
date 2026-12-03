import { requireThat } from './protocol.js';

export const permissions = ['read', 'work', 'helm', 'admin', 'mirror', 'attention'] as const;
export type Permission = typeof permissions[number];
const steering = ['read', 'helm', 'admin'] as const;
export const personPermissions: Permission[] = ['admin'];
export function permits(grants: Permission[], permission: Permission): boolean {
  if (permission === 'work' || permission === 'mirror' || permission === 'attention') return grants.includes(permission);
  return steering.some((layer, index) => grants.includes(layer) && index >= steering.indexOf(permission));
}
export function boatPermissions(value: unknown, confirmAdmin: unknown): Permission[] {
  if (value === undefined) return ['work', 'read'];
  requireThat(Array.isArray(value) && value.length <= permissions.length && value.every((p) => permissions.includes(p)), 400, 'permissions must be a subset of read, work, helm, admin, mirror, attention');
  requireThat(!value.includes('attention') || value.includes('mirror'), 400, 'attention is granted to a mirror boat only');
  const selected = [...new Set(value)] as Permission[];
  requireThat(!selected.includes('admin') || confirmAdmin === true, 400, 'admin grants credential management and account deletion; explicitly confirmAdmin to grant it');
  const layer = [...steering].reverse().find((p) => selected.includes(p));
  return [...(selected.includes('work') ? ['work'] as const : []), ...(selected.includes('mirror') ? ['mirror'] as const : []),
    ...(selected.includes('attention') ? ['attention'] as const : []), ...(layer ? [layer] : [])];
}
export function requiredPermission(path: string, method: string): Permission | undefined {
  if (path === 'requests/starts' || path === 'requests/reviews' || /^requests\/[^/]+\/start$/.test(path)) return 'work';
  if (path === 'cards/answers' || /^cards\/answers\/[^/]+$/.test(path)) return undefined;
  if (path === '_boat' && method === 'GET') return undefined;
  if (path === 'mirror/attention' && method === 'PUT') return 'mirror';
  if (path === 'mirror/attention' && method === 'GET' || path === 'mirror/attention/acks' && method === 'POST') return 'attention';
  if (mirrorBoatRoute(path, method)) return 'mirror';
  if (path === '_issue' || path === 'boats' && method === 'POST' || path.startsWith('boats/') && method !== 'GET' || !path && method === 'DELETE') return 'admin';
  if (path === '_claim' || path === 'claims' || path.startsWith('workers/')) return 'work';
  if (path.startsWith('helm/') || path === 'dispatches' && method === 'POST' || /^dispatches\/[^/]+\/(cancel|messages)$/.test(path) && method === 'POST') return 'helm';
  if (/^(documents|dispatches)\/[^/]+\/ack$/.test(path) && method === 'POST') return 'read';
  if (method === 'GET') return 'read';
  return undefined;
}
export function mirrorBoatRoute(path: string, method: string): boolean {
  return path === 'mirror/snapshot' && method === 'PUT' || path === 'mirror/calls' && method === 'GET'
    || /^mirror\/calls\/[A-Za-z0-9_-]+\/(take|answer)$/.test(path) && method === 'POST'
    || /^mirror\/files\/[A-Za-z0-9_-]+$/.test(path) && method === 'GET';
}
