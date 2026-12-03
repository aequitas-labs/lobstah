import { StringDecoder } from 'node:string_decoder';

export interface ScrubValue {
  name: string;
  value: string;
}

export function scrubForms(values: readonly ScrubValue[]): Array<{ form: string; mark: string }> {
  const markByForm = new Map<string, string>();
  for (const { name, value } of values) {
    if (!value) continue;
    const mark = `‹${name}›`;
    const base64 = Buffer.from(value, 'utf8').toString('base64');
    for (const form of [value, base64, base64.replace(/=+$/, ''), Buffer.from(value, 'utf8').toString('base64url'), encodeURIComponent(value), JSON.stringify(value).slice(1, -1)]) {
      const longerValuesMarkWins = !markByForm.has(form) || markByForm.get(form)!.length < mark.length;
      if (form && longerValuesMarkWins) markByForm.set(form, mark);
    }
  }
  const containingFormsReplacedWholeFirst = (a: { form: string }, b: { form: string }) => b.form.length - a.form.length;
  return [...markByForm].map(([form, mark]) => ({ form, mark })).sort(containingFormsReplacedWholeFirst);
}

function longestPartialForm(forms: ReadonlyArray<{ form: string }>): number {
  return Math.max(0, ...forms.map((f) => f.form.length - 1));
}

export class OutputScrubber {
  private forms: Array<{ form: string; mark: string }>;
  private longestPartialForm: number;
  private readonly values: ScrubValue[];
  private readonly decoder = new StringDecoder('utf8');
  private pending = '';
  replaced = 0;

  constructor(values: readonly ScrubValue[]) {
    this.values = [...values];
    this.forms = scrubForms(this.values);
    this.longestPartialForm = longestPartialForm(this.forms);
  }

  add(value: ScrubValue): void {
    this.values.push(value);
    this.forms = scrubForms(this.values);
    this.longestPartialForm = longestPartialForm(this.forms);
  }

  push(chunk: Buffer | string): string {
    return this.scrub(this.pending + (typeof chunk === 'string' ? chunk : this.decoder.write(chunk)), false);
  }

  end(): string {
    return this.scrub(this.pending + this.decoder.end(), true);
  }

  private scrub(text: string, endOfStream: boolean): string {
    const safe = endOfStream ? text.length : Math.max(0, text.length - this.longestPartialForm);
    let out = '';
    let at = 0;
    for (;;) {
      let hit: { index: number; form: string; mark: string } | undefined;
      for (const f of this.forms) {
        const index = text.indexOf(f.form, at);
        if (index !== -1 && (!hit || index < hit.index)) hit = { index, ...f };
      }
      if (!hit || hit.index >= safe) break;
      out += text.slice(at, hit.index) + hit.mark;
      at = hit.index + hit.form.length;
      this.replaced += 1;
    }
    const emitEnd = Math.max(at, safe);
    out += text.slice(at, emitEnd);
    this.pending = text.slice(emitEnd);
    return out;
  }
}
