import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { fileReportPath } from './report-paths.js';
import { AttachmentError, copyAttachments } from './attachments.js';
import { uniqueTempPath, atomicRenameSync, laneDirs, lobstahHome } from './paths.js';
import type { Attachment, Lane } from './types.js';

export interface ReportMeta {
  key: string;
  title: string;
  author: string;
  filedAt: string;
  stateHash: string;
  bytes: number;
  dispatch?: string;
  lane?: Lane;
  trap?: string;
  grounds?: string;
  repo?: string;
  attachments: Attachment[];
  renamed?: Record<string, string>;
}

export class ReportError extends Error {}

const REPORT_MD = 'report.md';
const REPORT_JSON = 'report.json';

export function helmReportsRoot(): string {
  return path.join(lobstahHome(), 'reports');
}

export function dispatchReportKey(id: string, lane: Lane): string {
  return `report:${lane}:${id}`;
}

const GROUNDS_RE = /^[A-Za-z0-9._-]+$/;
const RID_RE = /^[a-f0-9]{8}$/;

export function reportDir(key: string): string | undefined {
  const d = /^report:(work|chore):([A-Za-z0-9-]+)$/.exec(key);
  if (d) return path.join(laneDirs(d[1] as Lane).state, d[2]!);
  const h = /^report:helm:([^:]+):([^:]+)$/.exec(key);
  if (h && GROUNDS_RE.test(h[1]!) && !h[1]!.startsWith('.') && RID_RE.test(h[2]!)) return path.join(helmReportsRoot(), h[1]!, h[2]!);
  return undefined;
}

export function markdownTitle(markdown: string): string | undefined {
  let fenced = false;
  for (const line of markdown.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    if (fenced) continue;
    const m = /^#\s+(.+?)\s*#*\s*$/.exec(line);
    if (m) return m[1];
  }
  return undefined;
}

export function briefTitle(brief: string): string {
  const title = markdownTitle(brief) ?? brief.split(/\r?\n/).find((l) => l.trim())?.trim() ?? '';
  return title.length > 100 ? `${title.slice(0, 99)}…` : title;
}

export interface FileReportOptions {
  key: string;
  file: string;
  attach?: string[];
  attachDirs?: string[];
  title?: string;
  fallbackTitle: string;
  author: string;
  maxBytes: number;
  dispatch?: string;
  lane?: Lane;
  trap?: string;
  grounds?: string;
  repo?: string;
  now?: Date;
}

export function fileReport(opts: FileReportOptions): ReportMeta {
  const dir = reportDir(opts.key);
  if (!dir) throw new ReportError(`not a report key: ${opts.key}`);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(opts.file);
  } catch {
    throw new ReportError(`report file does not exist: ${opts.file}`);
  }
  if (!stat.isFile()) throw new ReportError(`report file is not a regular file: ${opts.file}`);
  if (stat.size > opts.maxBytes) throw new ReportError(`report file exceeds ${opts.maxBytes} bytes: ${opts.file}`);
  const pageDir = path.dirname(path.resolve(opts.file));
  const sources = attachSources(pageDir, opts.attach ?? [], opts.attachDirs ?? []);
  fs.mkdirSync(dir, { recursive: true });
  let attached: Attachment[];
  try {
    attached = copyAttachments(sources, path.join(dir, 'attachments'), opts.maxBytes);
  } catch (err) {
    if (err instanceof AttachmentError) throw new ReportError(err.message);
    throw err;
  }
  const { markdown, linked } = linkAttachedImages(fs.readFileSync(opts.file, 'utf8'), pageDir, sources, attached);
  const previous = readReportAt(dir);
  const renamed: Record<string, string> = { ...previous?.renamed };
  sources.forEach((file, i) => {
    const base = path.basename(file);
    if (attached[i] && attached[i]!.name !== base) renamed[base] = attached[i]!.name;
  });
  for (const name of linked) delete renamed[name];
  const filedAt = (opts.now ?? new Date()).toISOString();
  const meta: ReportMeta = {
    key: opts.key,
    title: opts.title?.trim() || markdownTitle(markdown) || opts.fallbackTitle || opts.key,
    author: opts.author,
    filedAt,
    stateHash: createHash('sha1').update(`${opts.key}\n${filedAt}\n${markdown}`).digest('hex').slice(0, 16),
    bytes: Buffer.byteLength(markdown),
    ...(opts.dispatch ? { dispatch: opts.dispatch } : {}),
    ...(opts.lane ? { lane: opts.lane } : {}),
    ...(opts.trap ? { trap: opts.trap } : {}),
    ...(opts.grounds ? { grounds: opts.grounds } : {}),
    ...(opts.repo ? { repo: opts.repo } : {}),
    attachments: [...(previous?.attachments ?? []).filter((a) => !attached.some((b) => b.name === a.name)), ...attached],
    ...(Object.keys(renamed).length ? { renamed } : {}),
  };
  const write = (name: string, content: string) => {
    const file = path.join(dir, name);
    const tmp = uniqueTempPath(file);
    fs.writeFileSync(tmp, content);
    atomicRenameSync(tmp, file);
  };
  write(REPORT_MD, markdown);
  write(REPORT_JSON, `${JSON.stringify(meta, null, 2)}\n`);
  return meta;
}

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);

function underDir(dir: string, p: string): boolean {
  const rel = path.relative(dir, path.resolve(dir, p));
  return rel === '' || (rel.split(/[\\/]/)[0] !== '..' && !path.isAbsolute(rel));
}

function realOrResolved(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

function existsAs(p: string, kind: 'file' | 'dir'): boolean {
  try {
    const st = fs.statSync(p);
    return kind === 'file' ? st.isFile() : st.isDirectory();
  } catch {
    return false;
  }
}

export function attachSources(pageDir: string, attach: string[], dirs: string[]): string[] {
  const realPage = realOrResolved(pageDir);
  const fromPage = (flag: string, p: string): string => {
    if (!underDir(pageDir, p)) throw new ReportError(`${flag} ${p}: not under the page's directory ${pageDir}`);
    return path.resolve(pageDir, p);
  };
  const files = attach.map((p) => (path.isAbsolute(p) || existsAs(p, 'file') ? p : existsAs(path.resolve(pageDir, p), 'file') ? fromPage('--attach', p) : p));
  for (const d of dirs) {
    const dir = existsAs(d, 'dir') ? path.resolve(d) : fromPage('--attach-dir', d);
    if (!existsAs(dir, 'dir')) throw new ReportError(`--attach-dir ${d}: no such directory`);
    if (!underDir(realPage, realOrResolved(dir))) throw new ReportError(`--attach-dir ${d}: not under the page's directory ${pageDir}`);
    const images = fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && IMAGE_EXTS.has(path.extname(e.name).toLowerCase()))
      .map((e) => path.join(dir, e.name))
      .sort();
    if (images.length === 0) throw new ReportError(`--attach-dir ${d}: no images (${[...IMAGE_EXTS].join(' ')}) in it`);
    files.push(...images);
  }
  return files;
}

export interface LinkedImages {
  markdown: string;
  linked: Set<string>;
}

export function linkAttachedImages(markdown: string, pageDir: string, sources: readonly string[], attached: readonly Attachment[]): LinkedImages {
  const stored = new Map<string, string>();
  sources.forEach((file, i) => attached[i] && stored.set(realOrResolved(file), attached[i]!.name));
  const linked = new Set<string>();
  const rewritten = rewriteImageLinks(markdown, (target) => {
    const name = underDir(pageDir, target) && stored.get(realOrResolved(path.resolve(pageDir, target)));
    if (name) linked.add(name);
    return name || undefined;
  });
  return { markdown: rewritten, linked };
}

const URL_RE = /^[a-z][a-z0-9+.-]+:/i;

export function rewriteImageLinks(markdown: string, map: (target: string) => string | undefined): string {
  let fenced = false;
  return markdown
    .split(/(?<=\n)/)
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) {
        fenced = !fenced;
        return line;
      }
      if (fenced) return line;
      return line
        .split(/(`+[^`]*`+)/)
        .map((part, i) =>
          i % 2 === 1
            ? part
            : part.replace(/(!\[(?:[^\]\\]|\\.)*\]\(\s*)(<[^>\n]*>|[^\s)]+)((?:\s+"[^"]*")?\s*\))/g, (all, open: string, raw: string, close: string) => {
                const target = raw.startsWith('<') ? raw.slice(1, -1) : raw;
                let decoded = target;
                try {
                  decoded = decodeURI(target);
                } catch {
                }
                const next = map(decoded);
                if (next === undefined) return all;
                return `${open}${/[\s()]/.test(next) ? `<${next}>` : next}${close}`;
              }),
        )
        .join('');
    })
    .join('');
}

export function unattachedImages(markdown: string, meta: Pick<ReportMeta, 'attachments' | 'renamed'>): string[] {
  const missing = new Set<string>();
  rewriteImageLinks(markdown, (target) => {
    if (URL_RE.test(target)) return undefined;
    const bare = target === path.basename(target) && target === path.win32.basename(target);
    const name = meta.renamed?.[target] ?? target;
    if (!bare || !meta.attachments.some((a) => a.name === name)) missing.add(target);
    return undefined;
  });
  return [...missing];
}

export function newHelmReportKey(grounds: string): string {
  if (!GROUNDS_RE.test(grounds) || grounds.startsWith('.')) throw new ReportError(`not a grounds name: ${grounds}`);
  return `report:helm:${grounds}:${randomBytes(4).toString('hex')}`;
}

function readReportAt(dir: string): ReportMeta | undefined {
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(dir, REPORT_JSON), 'utf8')) as ReportMeta;
    return typeof meta.key === 'string' && typeof meta.filedAt === 'string' ? meta : undefined;
  } catch {
    return undefined;
  }
}

export function readReport(key: string): ReportMeta | undefined {
  const file = fileReportPath(key);
  if (file) {
    try {
      const stat = fs.statSync(file);
      const markdown = fs.readFileSync(file, 'utf8');
      return { key, title: markdownTitle(markdown) ?? path.basename(file), author: '', filedAt: stat.mtime.toISOString(),
        stateHash: createHash('sha1').update(markdown).digest('hex').slice(0, 16), bytes: stat.size, attachments: [] };
    } catch { return undefined; }
  }
  const dir = reportDir(key);
  const meta = dir ? readReportAt(dir) : undefined;
  return meta?.key === key ? meta : undefined;
}

export function reportMarkdownPath(key: string): string | undefined {
  if (key.startsWith('report:file:')) return fileReportPath(key);
  const dir = reportDir(key);
  const file = dir && path.join(dir, REPORT_MD);
  return file && readReport(key) && fs.existsSync(file) ? file : undefined;
}

export function readReportMarkdown(key: string): string | undefined {
  const file = reportMarkdownPath(key);
  try {
    return file ? fs.readFileSync(file, 'utf8') : undefined;
  } catch {
    return undefined;
  }
}

export function resolveReportFile(key: string, name: string): string | undefined {
  if (!name || name !== path.basename(name) || name !== path.win32.basename(name) || name === '.' || name === '..') return undefined;
  const meta = readReport(key);
  const dir = reportDir(key);
  if (!meta || !dir) return undefined;
  const stored = meta.renamed?.[name] ?? name;
  const hit = meta.attachments.find((a) => a.name === stored);
  if (!hit) return undefined;
  const file = path.join(dir, 'attachments', hit.name);
  return fs.existsSync(file) ? file : undefined;
}

export function listReports(): ReportMeta[] {
  const found: ReportMeta[] = [];
  for (const lane of ['work', 'chore'] as Lane[]) {
    let names: string[] = [];
    try {
      names = fs.readdirSync(laneDirs(lane).state);
    } catch {
    }
    for (const id of names) {
      const meta = readReportAt(path.join(laneDirs(lane).state, id));
      if (meta?.key === dispatchReportKey(id, lane)) found.push(meta);
    }
  }
  let grounds: string[] = [];
  try {
    grounds = fs.readdirSync(helmReportsRoot());
  } catch {
  }
  for (const g of grounds) {
    let rids: string[] = [];
    try {
      rids = fs.readdirSync(path.join(helmReportsRoot(), g));
    } catch {
      continue;
    }
    for (const rid of rids) {
      const meta = readReportAt(path.join(helmReportsRoot(), g, rid));
      if (meta?.key === `report:helm:${g}:${rid}`) found.push(meta);
    }
  }
  return found.sort((a, b) => b.filedAt.localeCompare(a.filedAt) || a.key.localeCompare(b.key));
}

export function removeHelmReport(key: string): void {
  if (!key.startsWith('report:helm:')) return;
  const dir = reportDir(key);
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
}
