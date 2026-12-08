const childProcess = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { syncBuiltinESMExports } = require('node:module');
const spawn = childProcess.spawn;
childProcess.spawn = function (...args) {
  const child = spawn.apply(this, args);
  const command = args[1];
  const home = process.env.LOBSTAH_HOME;
  if (home && child.pid && Array.isArray(command) && command.includes('glass') && command.includes('--port')) {
    fs.appendFileSync(path.join(home, 'test-glass-pids'), `${child.pid}\n`);
  }
  return child;
};
syncBuiltinESMExports();
if (process.argv.includes('glass') && process.argv.includes('--port') && process.env.LOBSTAH_TEST_GLASS_START_DELAY_MS) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env.LOBSTAH_TEST_GLASS_START_DELAY_MS));
}
