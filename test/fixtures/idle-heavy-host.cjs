const fs = require('node:fs');
const path = require('node:path');
function idleHost() {
  const home = process.env.LOBSTAH_HOME;
  if (!home) return;
  const dir = path.join(home, 'heavy');
  const file = path.join(dir, 'host.json');
  const temp = `${file}.${process.pid}.test`;
  const now = Date.now();
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(temp, JSON.stringify({ samples: [
      { at: now - 30_000, idleMs: 0, totalMs: 0, memoryPressure: 'normal' },
      { at: now, idleMs: 8000, totalMs: 10_000, memoryPressure: 'normal' },
    ] }));
    fs.renameSync(temp, file);
  } catch {}
}
idleHost();
setInterval(idleHost, 100).unref();
