import type { Config } from './config.js';

type GroundsConfig = Pick<Config, 'grounds'>;

export function displayGrounds(id: string, cfg: GroundsConfig): string {
  return Object.keys(cfg.grounds).length === 0 && id === 'fleet' ? 'home' : id;
}

export function storageGrounds(name: string, cfg: GroundsConfig): string {
  return Object.keys(cfg.grounds).length === 0 && name === 'home' ? 'fleet' : name;
}
