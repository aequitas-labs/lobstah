import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { codexInvocation } from '@lobstah/core';

const HOOK_LIST_TIMEOUT_MS = 15_000;

export interface CodexListedHook {
  key: string;
  command?: string;
  currentHash: string;
  trustStatus: string;
}

export type CodexHookList = ReadonlyMap<string, CodexListedHook>;

export interface CodexHookTrustValues {
  trusted_hash: string;
  trusted_content_hash?: string;
}

export function codexHookTrustValues(currentHash: string): CodexHookTrustValues {
  const [hookHash, contentHash] = currentHash.split('/');
  return { trusted_hash: hookHash!, ...(contentHash ? { trusted_content_hash: contentHash } : {}) };
}

export function codexHookTrustToml(values: CodexHookTrustValues): string {
  const fields = Object.entries(values).map(([field, value]) => `${field}=${JSON.stringify(value)}`);
  return `{${fields.join(',')}}`;
}

function hookListFromReply(reply: { result?: { data?: Array<{ hooks?: unknown }> } }): CodexHookList | undefined {
  const hooks = reply.result?.data?.[0]?.hooks;
  if (!Array.isArray(hooks)) return undefined;
  const listed = hooks.filter((hook): hook is CodexListedHook => typeof hook?.key === 'string' && typeof hook?.currentHash === 'string');
  return new Map(listed.map((hook) => [hook.key, hook]));
}

export function listCodexHooks(cwd: string, opts: { env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}): Promise<CodexHookList | undefined> {
  const invocation = codexInvocation(['app-server', '--listen', 'stdio://']);
  if (!invocation) return Promise.resolve(undefined);
  const listRequestId = 2;
  const requests = [
    { id: 1, method: 'initialize', params: { clientInfo: { name: 'lobstah', title: 'lobstah', version: '0' }, capabilities: { experimentalApi: true } } },
    { method: 'initialized' },
    { id: listRequestId, method: 'hooks/list', params: { cwds: [cwd] } },
  ];
  return new Promise((resolve) => {
    const server = spawn(invocation.file, invocation.argv, { env: { ...process.env, ...opts.env }, stdio: ['pipe', 'pipe', 'ignore'] });
    const finish = (list: CodexHookList | undefined): void => {
      clearTimeout(timer);
      server.kill();
      resolve(list);
    };
    const timer = setTimeout(() => finish(undefined), opts.timeoutMs ?? HOOK_LIST_TIMEOUT_MS);
    server.on('error', () => finish(undefined));
    server.on('exit', () => finish(undefined));
    server.stdin.on('error', () => finish(undefined));
    createInterface({ input: server.stdout }).on('line', (line) => {
      try {
        const reply = JSON.parse(line) as { id?: unknown; result?: { data?: Array<{ hooks?: unknown }> } };
        if (reply.id === listRequestId) finish(hookListFromReply(reply));
      } catch {
      }
    });
    server.stdin.write(requests.map((request) => `${JSON.stringify(request)}\n`).join(''));
  });
}
