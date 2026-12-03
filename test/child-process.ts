import type { ChildProcess } from 'node:child_process';

export async function stopChildren(children: ChildProcess[]): Promise<void> {
  await Promise.all(
    children.map(
      (child) =>
        new Promise<void>((resolve) => {
          const neverStartedOrAlreadyGone = child.pid === undefined || child.exitCode !== null || child.signalCode !== null;
          if (neverStartedOrAlreadyGone) return resolve();
          child.once('exit', () => resolve());
          child.kill('SIGKILL');
        }),
    ),
  );
}
