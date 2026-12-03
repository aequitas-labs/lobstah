import { tabFromHash } from '../src/glass-diff.js';
import type { GlassRoute, GlassTab } from '../src/glass-diff.js';
import { visibleTabs } from './backend.js';

export const currentRoute = (): GlassRoute => {
  if (location.hash === '#decisions') return 'deck';
  const tab = tabFromHash(location.hash);
  return visibleTabs().includes(tab) ? tab : 'deck';
};

export const onRoute = (fn: (tab: GlassRoute) => void): (() => void) => {
  const changed = () => fn(currentRoute());
  window.addEventListener('hashchange', changed);
  window.addEventListener('popstate', changed);
  return () => {
    window.removeEventListener('hashchange', changed);
    window.removeEventListener('popstate', changed);
  };
};

export function navigateTab(event: MouseEvent, target: GlassTab): void {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button > 0) return;
  event.preventDefault();
  if (location.hash === '#' + target || (!location.hash && target === 'deck')) {
    history.replaceState(history.state, '', '#' + target);
    const section = document.getElementById(target);
    if (section) window.scrollTo(0, window.scrollY + section.getBoundingClientRect().top);
    return;
  }
  const { glassOverlay: _overlay, ...state } = history.state ?? {};
  history.pushState(state, '', '#' + target);
  window.dispatchEvent(new HashChangeEvent('hashchange'));
}
