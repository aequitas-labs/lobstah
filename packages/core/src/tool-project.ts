import fs from 'node:fs';
import path from 'node:path';
import { atomicRenameSync, lobstahHome, uniqueTempPath } from './paths.js';

export type ToolName = string;

export interface ToolProject {
  variable: string;
  value: string;
  at: string;
}

type SessionToolProjects = Record<ToolName, ToolProject>;

export interface InlineToolProject {
  tool: ToolName;
  variable: string;
  value: string;
}

const PROJECT_VALUE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

const INLINE_PROJECT = /(?:^|[\s;&|(`'"])([A-Z][A-Z0-9]*)_PROJECT=(\S+)\s+(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*([a-z][a-z0-9]*)(?:-[a-z0-9]+)?(?=$|[\s;&|)'"])/g;

export function toolProjectsInCommand(command: string): InlineToolProject[] {
  const found: InlineToolProject[] = [];
  for (const m of command.matchAll(INLINE_PROJECT)) {
    const prefix = m[1]!;
    const value = m[2]!.replace(/^['"]|['"]$/g, '');
    if (m[3] !== prefix.toLowerCase() || !PROJECT_VALUE.test(value)) continue;
    found.push({ tool: m[3]!, variable: `${prefix}_PROJECT`, value });
  }
  return found;
}

export function shellCommandText(toolInput: unknown): string | undefined {
  const input = toolInput as { command?: unknown; cmd?: unknown } | null | undefined;
  const command = input?.command ?? input?.cmd;
  if (typeof command === 'string') return command;
  if (Array.isArray(command) && command.every((part) => typeof part === 'string')) return command.join(' ');
  return undefined;
}

const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const projectsFile = (sessionId: string): string => path.join(lobstahHome(), 'tool-projects', `${sessionId}.json`);

function readSessionProjects(sessionId: string): SessionToolProjects {
  try { return JSON.parse(fs.readFileSync(projectsFile(sessionId), 'utf8')) as SessionToolProjects; } catch { return {}; }
}

export function recordToolProjects(sessionId: string, command: string, now: number = Date.now()): void {
  if (!SESSION_ID.test(sessionId)) return;
  const found = toolProjectsInCommand(command);
  if (found.length === 0) return;
  const projects = readSessionProjects(sessionId);
  const at = new Date(now).toISOString();
  for (const f of found) projects[f.tool] = { variable: f.variable, value: f.value, at };
  const file = projectsFile(sessionId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = uniqueTempPath(file);
  fs.writeFileSync(tmp, JSON.stringify(projects));
  atomicRenameSync(tmp, file);
}

export function toolProjectEnv(sessionId: string, tool: ToolName): Record<string, string> {
  if (!SESSION_ID.test(sessionId)) return {};
  const project = readSessionProjects(sessionId)[tool];
  return project && project.variable === `${tool.toUpperCase()}_PROJECT` &&
    typeof project.value === 'string' && PROJECT_VALUE.test(project.value) ? { [project.variable]: project.value } : {};
}
