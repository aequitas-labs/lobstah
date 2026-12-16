import * as os from 'node:os';
import * as path from 'node:path';
import { defineConfig } from 'vitest/config';

const windows = process.platform === 'win32';
const windowsWorkersSoGitCannotStarveWorkerRpc = Number(process.env.LOBSTAH_TEST_WORKERS) || 2;
const windowsGitHeadroomMs = 30_000;

const neverTouchTheRealHomes = {
  CLAUDE_CONFIG_DIR: path.join(os.tmpdir(), `lobstah-test-no-claude-${process.pid}`),
  LOBSTAH_TEST_NO_REAL_HOME: '1',
  AGENT_TURN_HOME: path.join(os.tmpdir(), `lobstah-test-agent-turn-${process.pid}`),
};
const neverAdoptTheHostHarness = { LOBSTAH_TEST_RUNNER_PID: String(process.pid) };
const leaveTheTerminalTitleAlone = { LOBSTAH_TERMINAL_TITLE: '0' };
const failWhenTheBuildIsOlderThanTheSource = 'test/stale-build.ts';

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts', 'services/*/test/**/*.test.ts', 'test/**/*.test.ts'],
    environment: 'node',
    setupFiles: [failWhenTheBuildIsOlderThanTheSource],
    exclude: ['services/wharf/**', '**/node_modules/**'],
    env: { ...neverTouchTheRealHomes, ...neverAdoptTheHostHarness, ...leaveTheTerminalTitleAlone },
    ...(windows && {
      maxWorkers: windowsWorkersSoGitCannotStarveWorkerRpc,
      minWorkers: 1,
      testTimeout: windowsGitHeadroomMs,
      hookTimeout: windowsGitHeadroomMs,
      teardownTimeout: windowsGitHeadroomMs,
    }),
  },
});
