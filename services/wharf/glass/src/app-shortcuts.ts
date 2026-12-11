import { openMessage } from '../../../../packages/glass-ui/ui/thread-actions.js';
import { supports } from './app-shell.js';
import type { ShellInfo } from './app-shell.js';

export const MESSAGE_HELM_ROUTE = '#message';

export function followMessageShortcut(info: ShellInfo | undefined, open: () => void = () => openMessage()): () => void {
  if (!supports(info, 'shortcuts')) return () => {};
  const follow = () => {
    if (location.hash !== MESSAGE_HELM_ROUTE) return;
    history.replaceState(history.state, '', '#deck');
    open();
  };
  follow();
  window.addEventListener('hashchange', follow);
  return () => window.removeEventListener('hashchange', follow);
}
