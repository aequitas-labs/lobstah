import { spawnSync } from 'node:child_process';
import { githubRepoFromOrigin } from '@lobstah/pick';
import type { Config } from '@lobstah/core';

let cached: { key: string; until: number; tools: Record<string, string> } | undefined;

export function configuredReviewTools(cfg: Pick<Config, 'repos'>): Record<string, string> {
  return Object.fromEntries(Object.entries(cfg.repos).flatMap(([key, repo]) => repo.reviewTool ? [[key, repo.reviewTool]] : []));
}

export function reviewTools(cfg: Pick<Config, 'repos'>, now = Date.now()): Record<string, string> {
  const repos = Object.entries(cfg.repos).filter(([, r]) => r.reviewTool && r.reviewTool !== 'github');
  const key = JSON.stringify(repos.map(([k, r]) => [k, r.path, r.origin, r.reviewTool]));
  if (cached?.key === key && now < cached.until) return cached.tools;
  const tools: Record<string, string> = {};
  for (const [, r] of repos) {
    const origin = r.origin ?? spawnSync('git', ['-C', r.path, 'remote', 'get-url', 'origin'], { encoding: 'utf8', timeout: 2000, windowsHide: true }).stdout?.trim();
    const repo = origin && githubRepoFromOrigin(origin);
    if (repo) tools[repo.toLowerCase()] = r.reviewTool!;
  }
  cached = { key, until: now + 60_000, tools };
  return tools;
}
