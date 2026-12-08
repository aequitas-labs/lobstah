import { checkHeavyLine } from '../packages/core/src/heavy.js';
import fs from 'node:fs';
import * as path from 'node:path';

export function primeHeavyHost(home: string, now = Date.now(), lastAdmissionAt?: number): void {
  const dir = path.join(home, 'heavy');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'host.json');
  const temp = `${file}.${process.pid}.test`;
  fs.writeFileSync(temp, JSON.stringify({
    samples: [
      { at: now - 30_000, idleMs: 0, totalMs: 0, memoryPressure: 'normal' },
      { at: now, idleMs: 8000, totalMs: 10_000, memoryPressure: 'normal' },
    ],
    ...(lastAdmissionAt === undefined ? {} : { lastAdmissionAt }),
  }));
  fs.renameSync(temp, file);
}

export function checkWithIdleHost(seq: number, now = Date.now()): ReturnType<typeof checkHeavyLine> {
  primeHeavyHost(process.env.LOBSTAH_HOME!, now);
  return checkHeavyLine(seq, now);
}
