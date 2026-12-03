export const HIDDEN_MARKER = /<!-- lobstah(?::[^>]*)? -->/;

export function hiddenMarker(tag?: string): string {
  return tag ? `<!-- lobstah:${tag} -->` : '<!-- lobstah -->';
}

export function markRepliesRule(tag?: string): string {
  return `End every comment or reply you post on the PR with \`${hiddenMarker(tag)}\` so lobstah knows you wrote it.`;
}
