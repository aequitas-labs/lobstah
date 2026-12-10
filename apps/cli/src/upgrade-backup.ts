import * as fs from 'node:fs';
import * as path from 'node:path';
import { lobstahHome } from '@lobstah/core';

export interface UpgradeBackup {
  restore(): void;
  discard(): void;
}

function copyUpgradePath(source: string, target: string): void {
  const stat = fs.lstatSync(source);
  if (stat.isSymbolicLink()) {
    const type = process.platform === 'win32' && fs.statSync(source).isDirectory() ? 'junction' : 'file';
    fs.symlinkSync(fs.readlinkSync(source), target, type);
  } else if (stat.isDirectory()) {
    fs.mkdirSync(target, { recursive: true, mode: stat.mode });
    for (const name of fs.readdirSync(source)) copyUpgradePath(path.join(source, name), path.join(target, name));
  } else {
    fs.copyFileSync(source, target);
    fs.chmodSync(target, stat.mode);
  }
}

function removeUpgradePath(target: string): void {
  const stat = fs.lstatSync(target, { throwIfNoEntry: false });
  if (stat?.isSymbolicLink()) fs.unlinkSync(target);
  else if (stat) fs.rmSync(target, { recursive: true, force: true });
}

export function globalPackageLink(packageRoot: string): string {
  packageRoot = fs.realpathSync(packageRoot);
  const store = packageRoot.indexOf(`${path.sep}.pnpm${path.sep}`);
  if (store < 0) return packageRoot;
  const prefix = packageRoot.slice(0, store);
  return [path.join(prefix, 'lobstah'), path.join(prefix, 'node_modules', 'lobstah')]
    .find((candidate) => {
      try { return fs.realpathSync(candidate) === packageRoot; }
      catch { return false; }
    }) ?? packageRoot;
}

export function backupUpgradePaths(paths: readonly string[]): UpgradeBackup {
  const backupRoot = path.join(lobstahHome(), 'upgrades');
  fs.mkdirSync(backupRoot, { recursive: true });
  const dir = fs.mkdtempSync(path.join(backupRoot, 'backup-'));
  const entries = [...new Set(paths)].map((target, index) => ({ target, saved: path.join(dir, String(index)), existed: fs.lstatSync(target, { throwIfNoEntry: false }) !== undefined }));
  try {
    for (const entry of entries) if (entry.existed) copyUpgradePath(entry.target, entry.saved);
  } catch (error) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw error;
  }
  return {
    restore: () => {
      for (const entry of entries) {
        removeUpgradePath(entry.target);
        if (entry.existed) {
          fs.mkdirSync(path.dirname(entry.target), { recursive: true });
          copyUpgradePath(entry.saved, entry.target);
        }
      }
    },
    discard: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
