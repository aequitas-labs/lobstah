import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Window } from 'happy-dom';
import { render } from 'preact';
import { MarkdownElements } from '../../../packages/glass-ui/ui/components/markdown.js';
import { fitView, setDiagramDrawer, zoomAround } from '../../../packages/glass-ui/ui/diagrams.js';
import type { DrawDiagram } from '../../../packages/glass-ui/ui/diagrams.js';
import { html } from '../../../packages/glass-ui/ui/html.js';

const CHART = 'stateDiagram-v2\n  [*] --> s0\n  s0 --> s1: you sign in';
const BROKEN = 'stateDiagram-v2\n  [*] --> s0\n  s0 -->';
const markdown = (chart: string) => `Before\n\n\`\`\`mermaid\n${chart}\n\`\`\`\n\n\`\`\`ts\nconst kept = true;\n\`\`\`\n`;

const PAGE_GLOBALS = ['document', 'window', 'innerWidth'] as const;
const global = globalThis as Record<(typeof PAGE_GLOBALS)[number], unknown>;
let page: Window;
let before: Record<string, unknown>;
let mounted: unknown[];

beforeEach(() => {
  page = new Window({ width: 1280, height: 800 });
  before = Object.fromEntries(PAGE_GLOBALS.map((name) => [name, global[name]]));
  mounted = [];
  global.document = page.document;
  global.window = page;
  global.innerWidth = page.innerWidth;
});

afterEach(async () => {
  setDiagramDrawer(undefined);
  for (const host of mounted) render(null, host as never);
  await page.happyDOM.close();
  for (const name of PAGE_GLOBALS) global[name] = before[name];
});

function show(text: string): HTMLElement {
  const host = page.document.createElement('div');
  page.document.body.appendChild(host);
  mounted.push(host);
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

    await vi.waitFor(() => expect(host.querySelector('.mddiagram-fit svg.drawn-chart')).not.toBeNull());
    expect(drawn).toEqual([CHART]);
    expect(codeBlocks(host)).toEqual(['const kept = true;']);

    const toggle = host.querySelector<HTMLButtonElement>('.mddiagram-toggle')!;
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    toggle.click();
    await vi.waitFor(() => expect(toggle.getAttribute('aria-pressed')).toBe('true'));
    expect(codeBlocks(host)).toEqual([CHART, 'const kept = true;']);
    expect(host.querySelector('.mddiagram-fit')).toBeNull();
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

const chart = (id: string, width: number, height: number) =>
  `<svg id="${id}" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}"><g id="${id}-node"></g></svg>`;

describe('fitting a diagram to its box', () => {
  it('lets every diagram shrink to the box width but never grow past its own size', async () => {
    const charts = [chart('glass-diagram-1', 2983, 2629), chart('glass-diagram-2', 240, 120)];
    setDiagramDrawer(async () => charts.shift()!);
    const host = show(`\`\`\`mermaid\n${CHART}\n\`\`\`\n\n\`\`\`mermaid\n${CHART}\n\`\`\`\n`);

    await vi.waitFor(() => expect(host.querySelectorAll('.mddiagram-fit svg')).toHaveLength(2));
    const fitted = [...host.querySelectorAll<SVGSVGElement>('.mddiagram-fit svg')].map((svg) => ({
      width: svg.getAttribute('width'),
      height: svg.getAttribute('height'),
      maxWidth: svg.style.maxWidth,
    }));
    expect(fitted).toEqual([
      { width: '100%', height: null, maxWidth: '2983px' },
      { width: '100%', height: null, maxWidth: '240px' },
    ]);
  });

  it('fits the whole diagram on the page at first, and never zooms a small one past its own size', () => {
    expect(fitView({ width: 2000, height: 1000 }, { width: 432, height: 832 })).toEqual({ scale: 0.2, x: 16, y: 316 });
    expect(fitView({ width: 200, height: 100 }, { width: 1232, height: 832 })).toEqual({ scale: 1, x: 516, y: 366 });
    expect(zoomAround({ scale: 1, x: 0, y: 0 }, 2, 100, 50)).toEqual({ scale: 2, x: -100, y: -50 });
  });
});

describe('the full-page diagram', () => {
  async function opened(): Promise<HTMLElement> {
    setDiagramDrawer(async () => chart('glass-diagram-7', 1600, 900));
    const host = show(markdown(CHART));
    await vi.waitFor(() => expect(host.querySelector('.mddiagram-expand')).not.toBeNull());
    host.querySelector<HTMLButtonElement>('.mddiagram-expand')!.click();
    await vi.waitFor(() => expect(page.document.querySelector('.dviewer')).not.toBeNull());
    return page.document.querySelector<HTMLElement>('.dviewer') as unknown as HTMLElement;
  }

  it('opens over the page at the diagram’s own size, with its ids kept apart from the boxed copy', async () => {
    const viewer = await opened();

    expect(viewer.getAttribute('role')).toBe('dialog');
    expect(viewer.parentElement).toBe(page.document.body as unknown as HTMLElement);
    const svg = viewer.querySelector('svg')!;
    expect([svg.id, svg.getAttribute('width'), svg.getAttribute('height')]).toEqual(['glass-diagram-7-full', '1600', '900']);
    expect(viewer.querySelector('g')!.id).toBe('glass-diagram-7-full-node');
    expect(page.document.querySelector('.mddiagram-fit svg')!.id).toBe('glass-diagram-7');
  });

  it('zooms in and out from its buttons and fits again', async () => {
    const viewer = await opened();
    const zoom = () => viewer.querySelector('.dviewer-zoom')!.textContent;
    const press = async (selector: string, shown: string) => {
      viewer.querySelector<HTMLButtonElement>(selector)!.click();
      await vi.waitFor(() => expect(zoom()).toBe(shown));
    };

    expect(zoom()).toBe('100%');
    await press('.dviewer-in', '125%');
    await press('.dviewer-in', '156%');
    await press('.dviewer-out', '125%');
    await press('.dviewer-fit', '100%');
  });

  it('closes on Esc without the key reaching the card underneath, and from its close button', async () => {
    const reachedPage: string[] = [];
    page.document.addEventListener('keydown', (event) => reachedPage.push((event as KeyboardEvent).key));
    await opened();

    page.document.dispatchEvent(new page.KeyboardEvent('keydown', { key: '1', bubbles: true }));
    page.document.dispatchEvent(new page.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await vi.waitFor(() => expect(page.document.querySelector('.dviewer')).toBeNull());
    expect(reachedPage).toEqual([]);

    page.document.querySelector<HTMLButtonElement>('.mddiagram-expand')!.click();
    await vi.waitFor(() => expect(page.document.querySelector('.dviewer-close')).not.toBeNull());
    page.document.querySelector<HTMLButtonElement>('.dviewer-close')!.click();
    await vi.waitFor(() => expect(page.document.querySelector('.dviewer')).toBeNull());
  });
});
