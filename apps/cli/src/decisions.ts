import { runSealKey } from './run-seal.js';
import { answeredAt, cardCoversQuestion, decisionHandoff, handoffDecisions, archivedDecisionDir, decisionDir, decisionViewedAt, listDecisions, loadConfig, readDecision, readDecisionAck, readDecisionDetail, readRunAttempt, readStoredRunScript, scriptWarnings, standingDecisions, storageGrounds } from '@lobstah/core';
import type { DecisionAnswerPayload, DecisionMeta, GlassDecision, GlassRunCard, LobstahRequest, TendAttention } from '@lobstah/core';

export function decisionAttention(now: number, decisions: DecisionMeta[] = standingDecisions()): TendAttention[] {
  return decisions.map((d) => {
    const viewedAt = decisionViewedAt(d.key);
    return {
    kind: 'decision',
    key: d.key,
    stateHash: d.stateHash,
    id: d.dispatch ?? d.key,
    lane: d.lane ?? 'work',
    verb: 'decision',
    ageSecs: Math.max(0, Math.round((now - Date.parse(d.askedAt)) / 1000)),
    at: d.askedAt,
    standingSince: d.askedAt,
    note: d.title,
    ...(d.repo ? { repo: d.repo } : {}),
    ...(viewedAt ? { viewedAt } : {}),
    };
  });
}

export function hideFramedQuestions(
  attention: TendAttention[],
  decisions: Array<Pick<DecisionMeta, 'dispatch' | 'lane' | 'askedAt' | 'permission' | 'permissionsProposal'> & Partial<Pick<DecisionMeta, 'key' | 'questionAt'>>> = listDecisions(),
): TendAttention[] {
  const frames = decisions.filter((d) => !d.permission && !d.permissionsProposal);
  return attention.filter(
    (a) =>
      a.kind !== 'question' ||
      !frames.some((d) => cardCoversQuestion(d, a.id, a.lane, { verb: a.verb === 'blocked' ? 'blocked' : 'needs-decision', at: a.at ?? '', link: a.link })),
  );
}

export function glassRunCard(d: DecisionMeta): GlassRunCard | undefined {
  if (!d.run) return undefined;
  const dir = readDecision(d.key) ? decisionDir(d.key) : archivedDecisionDir(d.key);
  const stored = dir ? readStoredRunScript(dir) : undefined;
  const script = stored?.text ?? '';
  return {
    ...d.run,
    latest: readRunAttempt(d.key),
    script,
    warnings: scriptWarnings(script),
    ...(stored?.sha256 !== d.run.scriptSha256 ? { altered: true } : {}),
    sealKey: runSealKey().publicKey,
  };
}

export function glassDecisions(decisions: DecisionMeta[] = [...standingDecisions(), ...handoffDecisions()]): GlassDecision[] {
  return decisions.map((d) => {
    const viewedAt = decisionViewedAt(d.key);
    const handoff = decisionHandoff(d.key);
    return {
    ...(d.withdrawal ? { withdrawal: d.withdrawal, readOnly: true } : {}),
    key: d.key,
    title: d.title,
    ...(d.thread ? { thread: d.thread } : {}),
    ...(d.appStart ? { appStart: d.appStart } : {}),
    detail: readDecisionDetail(d.key) ?? '',
    options: d.options,
    ...(d.references?.length ? { references: d.references } : {}),
    ...(d.permission ? { permission: true } : {}),
    ...(d.permissionsProposal ? { permissionsProposal: d.permissionsProposal } : {}),
    ...(d.run ? { run: glassRunCard(d) } : {}),
    ...(d.optionNotes ? { optionNotes: d.optionNotes } : {}),
    attachments: d.attachments,
    ...(d.dispatch ? { dispatch: d.dispatch } : {}),
    ...(d.lane ? { lane: d.lane } : {}),
    ...(d.repo ? { repo: d.repo } : {}),
    askedBy: d.askedBy,
    askedAt: d.askedAt,
    stateHash: d.stateHash,
    ...(viewedAt ? { viewedAt } : {}),
    ...(handoff
      ? {
          handoff: {
            state: handoff.state,
            answeredAt: handoff.answer.answeredAt,
            ...(handoff.ack ? { ackedAt: handoff.ack.ackedAt } : {}),
          },
        }
      : {}),
    };
  });
}

export function decisionEventFields(r: LobstahRequest): Record<string, string> {
  const p = r.payload as unknown as DecisionAnswerPayload;
  const discussion = decisionDiscussionNext({ ...p, thread: readDecision(p.key)?.thread ?? p.thread });
  const next = [discussion, decisionHandoff(p.key)?.state === 'answered' ? ackNext(p.key) : undefined].filter(Boolean).join('; ');
  return {
    event: 'decision-answer',
    id: r.id,
    key: p.key,
    ...(p.dispatch ? { dispatch: p.dispatch } : {}),
    title: p.title,
    ...(p.thread ? { thread: p.thread } : {}),
    option: p.option ?? '',
    text: p.text ?? '',
    ...(p.run ? { runState: p.run.state, exitCode: String(p.run.exitCode), tail: p.run.tail } : {}),
    attachments: (p.attachments ?? []).map((a) => a.path).join(', '),
    from: r.from,
    at: r.at,
    ...(next ? { next } : {}),
  };
}

export function decisionDiscussionNext(answer: { key: string; text?: string; option?: string; thread?: string }): string | undefined {
  if (!answer.text?.trim() || answer.option) return undefined;
  return answer.thread
    ? `this card has become a discussion; reuse thread ${answer.thread}, then ask the next card with \`man ask --thread ${answer.thread}\``
    : `this card has become a discussion; ${decisionThreadNext(answer.key)}`;
}

export function decisionThreadNext(key: string, thread?: string): string {
  return thread
    ? `reuse thread ${thread} (\`man note ${thread} --link ${key}\`), then ask the next card with \`man ask --thread ${thread}\``
    : `start \`man thread new --title "<title>" --link ${key}\` or reuse a thread (\`man note <thread> --link ${key}\`), then ask the next card with \`man ask --thread <id>\``;
}

export function reusedTitleCard(asked: Pick<DecisionMeta, 'title' | 'grounds'> & Partial<Pick<DecisionMeta, 'key'>>, now: number = Date.now()): DecisionMeta | undefined {
  const config = loadConfig();
  const helmGrounds = asked.grounds === undefined ? undefined : storageGrounds(asked.grounds, config);
  const openKeys = new Set(standingDecisions(now).map((card) => card.key));
  return listDecisions().find((card) => {
    if (card.key === asked.key || card.title !== asked.title.trim() || card.thread || card.askedBy !== 'helm') return false;
    const cardGrounds = card.grounds === undefined ? undefined : storageGrounds(card.grounds, config);
    if (cardGrounds !== helmGrounds) return false;
    const ackedAt = readDecisionAck(card.key)?.ackedAt;
    const age = ackedAt === undefined ? Infinity : now - Date.parse(ackedAt);
    return openKeys.has(card.key) || (age >= 0 && age <= 24 * 60 * 60 * 1000);
  });
}

const ackNext = (key: string) => `act on it, then \`lobstah man ack ${key} "<what you did>"\`; until then the card spins in the glass and blocks your turn end`;

export function decisionLine(r: LobstahRequest): string {
  const p = r.payload as unknown as DecisionAnswerPayload;
  const decision = readDecision(p.key);
  const handoff = decisionHandoff(p.key);
  const delivered = !handoff && decision?.dispatch && decision.questionAt && answeredAt(decision.dispatch, decision.lane ?? 'work', decision.questionAt);
  const what = [
    p.option && `option "${p.option}"`,
    p.text && `text: ${p.text}`,
    p.attachments?.length > 0 && `files: ${p.attachments.map((a) => a.path).join(', ')}`,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    `- decision-answer ${p.key}${p.dispatch ? ` (${p.dispatch})` : ''} — ${p.title} · ${what} (request ${r.id}). ` +
    (delivered
      ? 'The answer was delivered to the worker’s inbox.'
      : handoff?.state === 'answered'
        ? `Act on it (for a dispatch, usually \`lobstah send <dispatch> --for-decision ${p.key} "<instruction>"\`), then \`lobstah man ack ${p.key} "<what you did>"\` unless the send acked it.`
        : 'Act on it; for a dispatch, usually `lobstah send <dispatch> "<instruction>"`.')
  );
}
