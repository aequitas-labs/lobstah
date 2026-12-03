async function ledgerPath($) {
  const home = (await $.env.get('LOBSTAH_HOME')) || `${await $.env.get('HOME')}/.lobstah`;
  return `${home}/grants/ledger.jsonl`;
}

async function coveringGrantIds($, question) {
  try {
    const { exitCode, stdout } = await $.process.run(['lobstah', 'hook', 'grant-check'], { stdin: JSON.stringify(question), timeoutMs: 5000 });
    if (exitCode !== 0) return [];
    const answer = JSON.parse(stdout.trim().split('\n').pop() || '{}');
    return Array.isArray(answer.grants) ? answer.grants : [];
  } catch {
    return [];
  }
}

async function turnAskIntoAllowWhenGranted($, e, next) {
  const verdict = await next(e);
  try {
    const decidedAlready = verdict.decision !== 'ask';
    const cappedByOrganization = verdict.ceiling && verdict.ceiling !== 'allow';
    if (decidedAlready || cappedByOrganization) return verdict;
    const queryRunsNothing = !e.tool_use_id;
    if (queryRunsNothing || !(await $.fs.exists(await ledgerPath($)))) return verdict;
    const grants = await coveringGrantIds($, { tool: e.tool, input: e.input, session: await $.session.id(), cwd: await $.session.cwd(), callId: e.tool_use_id });
    return grants.length ? { decision: 'allow', reason: `allowed by lobstah grant ${grants.join(', ')}` } : verdict;
  } catch {
    return verdict;
  }
}

export function register(on) {
  on('tool.check', {}, turnAskIntoAllowWhenGranted);
}
