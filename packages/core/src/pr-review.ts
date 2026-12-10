export const REVIEW_PRESETS = {
  github: 'https://github.com/{owner}/{repo}/pull/{number}',
  graphite: 'https://app.graphite.com/github/pr/{owner}/{repo}/{number}',
  linear: 'https://linear.review/{owner}/{repo}/pull/{number}',
  'linear-app': 'linear://review/{owner}/{repo}/pull/{number}',
} as const;

export interface PullRequestReference {
  owner: string;
  repo: string;
  number: number;
}

function pullRequestPatterns(reviewTools: Readonly<Record<string, string>>): string[] {
  const templates = new Set<string>(Object.values(REVIEW_PRESETS));
  for (const tool of Object.values(reviewTools)) if (validReviewTool(tool) && !Object.hasOwn(REVIEW_PRESETS, tool)) templates.add(tool);
  return [...templates, 'pr:{owner}/{repo}#{number}'].map((template) => {
    const captured = new Set<string>();
    return template.split(/(\{(?:owner|repo|number)\})/).map((part) => {
      const field = /^\{(owner|repo|number)\}$/.exec(part)?.[1];
      if (!field) return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (captured.has(field)) return `\\k<${field}>`;
      captured.add(field);
      return `(?<${field}>${field === 'number' ? '\\d+' : '[A-Za-z0-9_.-]+'})`;
    }).join('');
  });
}

function matchedPullRequest(match: RegExpMatchArray): PullRequestReference | undefined {
  const owner = match.groups?.owner, repo = match.groups?.repo;
  const number = Number(match.groups?.number);
  return owner && repo && Number.isSafeInteger(number) && number > 0 ? { owner, repo, number } : undefined;
}

export function parsePullRequestReference(text: string, reviewTools: Readonly<Record<string, string>> = {}): PullRequestReference | undefined {
  for (const pattern of pullRequestPatterns(reviewTools)) {
    const match = new RegExp(`^${pattern}(?:[/?#&].*)?$`).exec(text.trim());
    const reference = match && matchedPullRequest(match);
    if (reference) return reference;
  }
  return undefined;
}

export function scanPullRequestReferences(text: string, reviewTools: Readonly<Record<string, string>> = {}): PullRequestReference[] {
  const mentions: { index: number; reference: PullRequestReference }[] = [];
  for (const pattern of pullRequestPatterns(reviewTools)) {
    const matcher = new RegExp(`(?<![A-Za-z0-9_:/.-])${pattern}(?=$|[\\s/?#&<>"'\x60)\\]},.!;:])`, 'g');
    for (const match of text.matchAll(matcher)) {
      const reference = matchedPullRequest(match);
      if (reference) mentions.push({ index: match.index!, reference });
    }
  }
  const references = new Map<string, PullRequestReference>();
  for (const { reference } of mentions.sort((left, right) => left.index - right.index)) {
    const key = `${reference.owner}/${reference.repo}#${reference.number}`.toLowerCase();
    if (!references.has(key)) references.set(key, reference);
  }
  return [...references.values()];
}

export function validReviewTool(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (Object.hasOwn(REVIEW_PRESETS, value)) return true;
  if (value.length > 2048 || !['owner', 'repo', 'number'].every((key) => value.includes(`{${key}}`))) return false;
  if (/\{(?!owner\}|repo\}|number\})|[\s<>]/.test(value)) return false;
  try {
    const url = new URL(value.replaceAll('{owner}', 'owner').replaceAll('{repo}', 'repo').replaceAll('{number}', '1'));
    return url.protocol === 'https:' && !url.username && !url.password;
  } catch { return false; }
}

export function prReviewUrl(url: string, tools: Readonly<Record<string, string>> = {}): string {
  const match = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/pull\/(\d+)(?:[/?#].*)?$/.exec(url);
  if (!match) return url;
  const owner = match[1]!, repo = match[2]!, number = match[3]!;
  const tool = tools[`${owner}/${repo}`.toLowerCase()] ?? 'github';
  if (tool === 'github') return url;
  if (!validReviewTool(tool)) return url;
  const template = REVIEW_PRESETS[tool as keyof typeof REVIEW_PRESETS] ?? tool;
  return template.replaceAll('{owner}', encodeURIComponent(owner)).replaceAll('{repo}', encodeURIComponent(repo)).replaceAll('{number}', number);
}
