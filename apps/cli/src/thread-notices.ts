import { staleThreadResolveCommand } from '@lobstah/core';
import type { Notice } from '@lobstah/core';

export function staleThreadNoticeFields(notice: Notice): Record<string, string> {
  const id = notice.refId!;
  return { notice: 'thread-stale', thread: id, text: notice.text, at: notice.at,
    next: `resolve it with \`${staleThreadResolveCommand(id)}\`` };
}
