import type { GlassPrefs } from '../src/glass-diff.js';

export function loadPrefs(): GlassPrefs {
  const st: GlassPrefs = {
    view: 'table',
    lane: '',
    repo: '',
    verb: '',
    q: '',
    lobs: true,
    chain: false,
    noticeKind: '',
    trapGroup: 'repo',
  };
  try {
    Object.assign(st, JSON.parse(localStorage.getItem('spyglass') || '{}'));
  } catch (e) {}
  if (st.view !== 'table' && st.view !== 'cards') st.view = 'table';
  st.lobs = st.lobs !== false;
  if (st.trapGroup !== 'repo' && st.trapGroup !== 'harness' && st.trapGroup !== 'status') st.trapGroup = 'repo';
  return st;
}

export function savePrefs(st: GlassPrefs): void {
  try {
    localStorage.setItem('spyglass', JSON.stringify(st));
  } catch (e) {}
}

export function loadLobHidden(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem('spyglass-lob-hidden') || '{}') || {};
  } catch (e) {
    return {};
  }
}

export function saveLobHidden(hidden: Record<string, string>): void {
  try {
    localStorage.setItem('spyglass-lob-hidden', JSON.stringify(hidden));
  } catch (e) {}
}
