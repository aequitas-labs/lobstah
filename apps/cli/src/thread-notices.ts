import { staleThreadResolveCommand } from '@lobstah/core';
import type { Notice } from '@lobstah/core';

export function staleThreadNoticeFields(notice: Notice): Record<string, string> {
  const id = notice.refId!;
  return { notice: 'thread-stale', thread: id, text: notice.text, at: notice.at,
    next: `resolve it with \`${staleThreadResolveCommand(id)}\`` };
}

export function threadReplyNext(threadId: string): string {
  return `reply with \`lobstah man say ${threadId} "<text>"\`; ` +
    `ask something that needs an answer with \`lobstah man ask --thread ${threadId} --title "<question>"\`; ` +
    `close it with \`lobstah man resolve ${threadId} --outcome answered|dropped|dispatched:<id>|planned:<url> --note "<line>"\`. ` +
    '`lobstah man note` replaces the summary panel and is not a reply';
}
