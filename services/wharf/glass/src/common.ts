import { html } from '../../../../packages/glass-ui/ui/html.js';

export { html };
export const value = (e: Event) => (e.currentTarget as HTMLInputElement).value;
export const when = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString() : 'unknown');
export type Action = (path: string, body: unknown) => Promise<boolean>;
