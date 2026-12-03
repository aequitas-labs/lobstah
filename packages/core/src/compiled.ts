export const COMPILED_BINARY: boolean = (() => {
  const bun = (globalThis as { Bun?: { main?: string } }).Bun;
  return bun !== undefined && String(bun.main ?? '').includes('$bunfs');
})();
