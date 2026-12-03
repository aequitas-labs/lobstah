import * as fs from 'node:fs';

const retriesWhileWindowsHoldsHandles = { maxRetries: 10, retryDelay: 100 };

export function removeTempDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true, ...retriesWhileWindowsHoldsHandles });
}
