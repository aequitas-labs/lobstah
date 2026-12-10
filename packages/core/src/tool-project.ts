import fs from 'node:fs';
import path from 'node:path';
import { atomicRenameSync, lobstahHome, uniqueTempPath } from './paths.js';

export type ToolName = string;

export interface ToolProject {
  variable: string;
  value: string;
  at: string;
}

type ParkedTargets = Record<string, ToolProject>;
type SessionParkProjects = Record<ToolName, ParkedTargets>;

export interface ParkCommand {
  tool: ToolName;
  targets: string[];
  project?: { variable: string; value: string };
}

const PROJECT_VALUE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

const PARK_INVOCATION = /(?:^|[\s;&|(`'"])((?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*)([a-z][a-z0-9]*)(?:-[a-z0-9]+)?\s+park((?:\s+[^\s;&|)`'"<>]+)*)/g;

const ASSIGNMENT = /([A-Za-z_][A-Za-z0-9_]*)=(\S*)/g;

function inlineProject(assignments: string, tool: ToolName): ParkCommand['project'] {
  const variable = `${tool.toUpperCase()}_PROJECT`;
  let project: ParkCommand['project'];
  for (const [, name, raw] of assignments.matchAll(ASSIGNMENT)) {
    if (name !== variable) continue;
    const value = raw!.replace(/^['"]|['"]$/g, '');
    project = PROJECT_VALUE.test(value) ? { variable, value } : undefined;
  }
  return project;
}

export function parkCommandsIn(command: string): ParkCommand[] {
  const found: ParkCommand[] = [];
  for (const m of command.matchAll(PARK_INVOCATION)) {
    const tool = m[2]!;
    const targets = m[3]!.split(/\s+/).filter(word => word !== '' && !word.startsWith('-'));
    if (targets.length === 0) continue;
    const project = inlineProject(m[1]!, tool);
    found.push({ tool, targets, ...(project ? { project } : {}) });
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
const projectsFile = (sessionId: string): string => path.join(lobstahHome(), 'park-projects', `${sessionId}.json`);

function readSessionParkProjects(sessionId: string): SessionParkProjects {
  try {
    const parsed = JSON.parse(fs.readFileSync(projectsFile(sessionId), 'utf8')) as unknown;
    return parsed && typeof parsed === 'object' ? parsed as SessionParkProjects : {};
  } catch {
    return {};
  }
}

export function recordParkProjects(sessionId: string, command: string, now: number = Date.now()): void {
  if (!SESSION_ID.test(sessionId)) return;
  const parks = parkCommandsIn(command);
  if (parks.length === 0) return;
  const projects = readSessionParkProjects(sessionId);
  const at = new Date(now).toISOString();
  for (const park of parks) {
    const targets: ParkedTargets = { ...projects[park.tool] };
    for (const target of park.targets) {
      if (park.project) targets[target] = { ...park.project, at };
      else delete targets[target];
    }
    projects[park.tool] = targets;
  }
  const file = projectsFile(sessionId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = uniqueTempPath(file);
  fs.writeFileSync(tmp, JSON.stringify(projects));
  atomicRenameSync(tmp, file);
}

export function parkProjectEnv(sessionId: string, tool: ToolName, waitCommands: readonly string[]): Record<string, string> {
  if (!SESSION_ID.test(sessionId)) return {};
  const targets = readSessionParkProjects(sessionId)[tool];
  if (!targets || typeof targets !== 'object') return {};
  const words = new Set(waitCommands.flatMap(command => command.split(/[\s'"]+/)));
  for (const [target, project] of Object.entries(targets)) {
    if (!words.has(target)) continue;
    if (project?.variable === `${tool.toUpperCase()}_PROJECT` && typeof project.value === 'string' && PROJECT_VALUE.test(project.value)) {
      return { [project.variable]: project.value };
    }
  }
  return {};
}
