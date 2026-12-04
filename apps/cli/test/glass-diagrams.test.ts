import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Window } from 'happy-dom';
import { render } from 'preact';
import { MarkdownElements } from '../../../packages/glass-ui/ui/components/markdown.js';
import { setDiagramDrawer } from '../../../packages/glass-ui/ui/diagrams.js';
import type { DrawDiagram } from '../../../packages/glass-ui/ui/diagrams.js';
import { html } from '../../../packages/glass-ui/ui/html.js';

const CHART = 'stateDiagram-v2\n  [*] --> s0\n  s0 --> s1: you sign in';
const BROKEN = 'stateDiagram-v2\n  [*] --> s0\n  s0 -->';
const markdown = (chart: string) => `Before\n\n\`\`\`mermaid\n${chart}\n\`\`\`\n\n\`\`\`ts\nconst kept = true;\n\`\`\`\n`;

const global = globalThis as { document?: unknown };
let page: Window;
let before: unknown;

beforeEach(() => {
  page = new Window();
  before = global.document;
  global.document = page.document;
});

afterEach(async () => {
  setDiagramDrawer(undefined);
  global.document = before;
  await page.happyDOM.close();
});

function show(text: string): HTMLElement {
  const host = page.document.createElement('div');
  page.document.body.appendChild(host);
  render(html`<div class="mdpage"><${MarkdownElements} text=${text} image=${() => null} /></div>`, host as never);
  return host as unknown as HTMLElement;
}

const codeBlocks = (host: Element) => [...host.querySelectorAll('pre.mdcode code')].map((code) => code.textContent);

describe('mermaid fences in glass markdown', () => {
  it('hands only the mermaid fence to the drawer and shows what it draws, with its source one toggle away', async () => {
    const drawn: string[] = [];
    const draw: DrawDiagram = async (source) => {
      drawn.push(source);
      return '<svg class="drawn-chart"><g></g></svg>';
    };
    setDiagramDrawer(draw);
    const host = show(markdown(CHART));

    await vi.waitFor(() => expect(host.querySelector('.mddiagram-scroll svg.drawn-chart')).not.toBeNull());
    expect(drawn).toEqual([CHART]);
    expect(codeBlocks(host)).toEqual(['const kept = true;']);

    const toggle = host.querySelector<HTMLButtonElement>('.mddiagram-toggle')!;
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    toggle.click();
    await vi.waitFor(() => expect(toggle.getAttribute('aria-pressed')).toBe('true'));
    expect(codeBlocks(host)).toEqual([CHART, 'const kept = true;']);
    expect(host.querySelector('.mddiagram-scroll')).toBeNull();
  });

  it('shows the source as code with a one-line error when the diagram does not parse', async () => {
    setDiagramDrawer(async () => {
      throw new Error('Parse error on line 3:\n...s0 -->\n-----^\nExpecting ID, got EOF');
    });
    const host = show(markdown(BROKEN));

    await vi.waitFor(() => expect(host.querySelector('.mddiagram-error')).not.toBeNull());
    expect(host.querySelector('.mddiagram-error')!.textContent).toBe('This diagram couldn’t be drawn: there’s an error on line 3.');
    expect(host.querySelector('.mddiagram svg')).toBeNull();
    expect(codeBlocks(host)).toEqual([BROKEN, 'const kept = true;']);
  });

  it('shows the source as code while the diagram is still being drawn', async () => {
    setDiagramDrawer(() => new Promise<string>(() => {}));
    const host = show(markdown(CHART));

    await vi.waitFor(() => expect(host.querySelector('.mddiagram[aria-busy="true"]')).not.toBeNull());
    expect(codeBlocks(host)).toEqual([CHART, 'const kept = true;']);
  });

  it('leaves the fence as code where the glass has no diagram drawer', () => {
    const host = show(markdown(CHART));

    expect(host.querySelector('.mddiagram')).toBeNull();
    expect(codeBlocks(host)).toEqual([CHART, 'const kept = true;']);
  });
});
