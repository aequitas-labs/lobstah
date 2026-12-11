import { attachmentBlock, pushRule, VERBS, WAITING_ON } from '@lobstah/core';
import type { Attachment, ChainPr } from '@lobstah/core';

export function buildPrompt(brief: string, opts: { id: string; nudge?: string; attachments?: Attachment[]; existingPr?: ChainPr; reviewJob?: boolean }): string {
  const backgroundWork = opts.reviewJob
    ? `Run every command in the foreground; never leave work running in the background. `
    : `If you start background work and end your turn to wait for it, you are woken when it finishes. `;
  const reporting =
    `Report status by running \`lobstah report ${opts.id} <verb> [note]\` (verbs: ${VERBS.join(', ')}). ` +
    `Attach a PR URL to your final report with \`--pr <url>\`. ` +
    `If your output is findings rather than code, end with \`done "<one-line note>" --report <file.md>\` and add its images with \`--attach <file>\`. ` +
    `Only your report finishes this dispatch: ending a turn without \`done\` or \`failed\` does not. ` +
    backgroundWork +
    `At natural checkpoints, check for operator messages with \`lobstah inbox ${opts.id}\` — ` +
    `messages also arrive automatically between your turns.`;
  const heavyLine =
    `Wrap full suites, builds and pushes in \`lobstah heavy -- <command>\`; lobstah decides when they run. ` +
    `Run it in the foreground, never with \`--bg\`: your session ends with your turn, before a \`--bg\` result reaches your inbox. ` +
    `The line admits one command every 30 seconds when host CPU and memory pressure allow it. \`lobstah heavy --history\` shows past runs.`;

  const parts = [
    `You are a dispatched coding agent supervised by lobstah. Dispatch id: ${opts.id}.`,
    `Work only inside the current directory — it is an isolated git worktree allocated for this dispatch.`,
    reporting,
    `Use \`needs-decision\` when you are blocked on a question only a human can answer, then stop. ` +
      `New operator messages may arrive between your turns as user messages; treat them as instructions from the dispatcher.`,
    `Before you wait on something outside lobstah (a human review, a PR review, a deploy), report ` +
      `\`lobstah report ${opts.id} paused "<note>" --waiting-on ${WAITING_ON.filter((w) => w !== 'heavy').join('|')} --link <url>\`. Report \`working\` when you resume. ` +
      `A turn that ends on \`paused\` ends your session and stops its background work. The same session resumes when an operator message arrives, ` +
      `the \`--until\` time passes, or the PR you wait on ends; a merged PR finishes the dispatch as done.`,
    ...(opts.reviewJob ? [] : [heavyLine]),
    opts.existingPr
      ? `Commit your work with clear messages. This chain already has PR ${opts.existingPr.url}. The runner does not push or open another PR. ` +
        `${pushRule(opts.existingPr.headRefName, opts.id)} ` +
        `Report done with the same PR URL. Do not merge anything.`
      : `Commit your work with clear messages. The runner pushes committed HEAD early and opens or adopts one draft PR for the branch when available, titled \`lobstah ${opts.id.slice(0, 8)}\`; do not create a duplicate PR. ` +
        `When finished, give that PR a real title (\`gh pr edit --title\`), mark it ready for review if appropriate, then report done with its URL. Do not merge anything.`,
    `--- BRIEF ---`,
    opts.existingPr
      ? `${brief}\n\nExisting chain PR: ${opts.existingPr.url}. Head branch: ${opts.existingPr.headRefName ?? 'inspect the PR'}. The runner will not push this follow-up.`
      : brief,
  ];
  if (opts.attachments?.length) parts.push(attachmentBlock(opts.attachments));
  if (opts.nudge) parts.push(`--- SUPERVISOR NOTE ---`, opts.nudge);
  return parts.join('\n\n');
}
