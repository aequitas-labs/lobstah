const MODEL_OWNERS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^(anthropic[/.])?(claude|opus|sonnet|haiku|fable)(\b|-|$)|^opusplan$/i, 'claude'],
  [/^(openai\/)?(gpt-|o\d+(\b|-|$)|codex-)/i, 'codex'],
];

export function modelHarness(model: string | undefined): string | undefined {
  if (!model) return undefined;
  return MODEL_OWNERS.find(([re]) => re.test(model))?.[1];
}

export interface HarnessModel {
  model?: string;
  dropped?: { model: string; owner: string };
}

export function modelForHarness(harness: string, model: string | undefined): HarnessModel {
  const owner = modelHarness(model);
  if (model && owner && owner !== harness) return { dropped: { model, owner } };
  return { model };
}

export function droppedModelNote(harness: string, dropped: NonNullable<HarnessModel['dropped']>): string {
  return `model ${dropped.model} is a ${dropped.owner} model — dropped, using ${harness}'s default`;
}
