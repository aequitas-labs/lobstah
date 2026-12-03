export function briefFirstLine(brief: string): string {
  return (brief.split(/\r?\n/, 1)[0] ?? '').trim().replace(/^#{1,6}\s+/, '').trim();
}
