import * as fs from 'node:fs';

function installedVersion(): string {
  const stampedIntoCompiledBinary = process.env.LOBSTAH_BUILD_VERSION;
  if (stampedIntoCompiledBinary) return stampedIntoCompiledBinary;
  try {
    const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      name?: string;
      version?: string;
    };
    if (pkg.name === 'lobstah' && typeof pkg.version === 'string') return pkg.version;
  } catch {
  }
  return '0.0.0-dev';
}

const VERSION = installedVersion();

export function lobstahVersion(): string {
  return VERSION;
}
