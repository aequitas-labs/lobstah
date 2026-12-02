import { it } from 'vitest';

const SPAWN_STARTUP_HEADROOM_MS = 30_000;

export const processTest = (name: string, run: () => void | Promise<void>) =>
  it(name, run, SPAWN_STARTUP_HEADROOM_MS);
