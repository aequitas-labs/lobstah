import mermaid from 'mermaid';
import type { MermaidConfig } from 'mermaid';
import { DIAGRAM_SCRIPT_GLOBAL } from './diagrams.js';
import type { DrawDiagram } from './diagrams.js';

const GLASS_OWNED_KEYS = [
  'secure',
  'securityLevel',
  'startOnLoad',
  'maxTextSize',
  'suppressErrorRendering',
  'maxEdges',
  'theme',
  'themeVariables',
  'themeCSS',
  'darkMode',
  'htmlLabels',
  'dompurifyConfig',
];

const LABEL_FORMATTING_TAGS = ['br', 'p', 'span', 'b', 'strong', 'i', 'em'];

const NATURAL_SIZE = { useMaxWidth: false };

function glassColours(): Record<string, string> {
  const root = getComputedStyle(document.documentElement);
  const token = (name: string, fallback: string) => root.getPropertyValue(`--${name}`).trim() || fallback;
  const bg = token('bg', '#0e1116');
  const card = token('card', '#161b22');
  const inset = token('inset', '#10151c');
  const line = token('line', '#2b3240');
  const lineHover = token('line-hover', '#3a455a');
  const rowHover = token('row-hover', '#1c2330');
  const fg = token('fg', '#dbe2ea');
  const dim = token('dim', '#8b96a5');
  return {
    darkMode: 'true',
    background: inset,
    fontFamily: getComputedStyle(document.body).fontFamily,
    fontSize: '13px',
    primaryColor: card,
    primaryBorderColor: lineHover,
    primaryTextColor: fg,
    secondaryColor: rowHover,
    secondaryBorderColor: line,
    secondaryTextColor: fg,
    tertiaryColor: bg,
    tertiaryBorderColor: line,
    tertiaryTextColor: fg,
    textColor: fg,
    lineColor: dim,
    mainBkg: card,
    nodeBorder: lineHover,
    clusterBkg: bg,
    clusterBorder: line,
    titleColor: fg,
    edgeLabelBackground: inset,
    labelBackgroundColor: inset,
    noteBkgColor: rowHover,
    noteBorderColor: lineHover,
    noteTextColor: fg,
    stateBkg: card,
    stateBorder: lineHover,
    compositeBackground: bg,
    compositeTitleBackground: rowHover,
    altBackground: bg,
    transitionColor: dim,
    transitionLabelColor: fg,
    stateLabelColor: fg,
    specialStateColor: fg,
    innerEndBackground: fg,
  };
}

function frontmatterLines(source: string): number {
  const match = /^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/.exec(source);
  return match ? match[0].split('\n').length - (match[1] ? 1 : 0) : 0;
}

function withSourceLine(error: unknown, offset: number): unknown {
  if (!offset || !(error instanceof Error)) return error;
  error.message = error.message.replace(/\bline (\d+)\b/i, (_, n: string) => `line ${Number(n) + offset}`);
  return error;
}

let initialized = false;
let drawn = 0;

const draw: DrawDiagram = async (source) => {
  if (!initialized) {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      dompurifyConfig: { ALLOWED_TAGS: LABEL_FORMATTING_TAGS, ALLOWED_ATTR: [] },
      suppressErrorRendering: true,
      secure: GLASS_OWNED_KEYS,
      theme: 'base',
      darkMode: true,
      themeVariables: glassColours(),
      flowchart: NATURAL_SIZE,
      sequence: NATURAL_SIZE,
      gantt: NATURAL_SIZE,
      journey: NATURAL_SIZE,
      timeline: NATURAL_SIZE,
      class: NATURAL_SIZE,
      state: NATURAL_SIZE,
      er: NATURAL_SIZE,
      pie: NATURAL_SIZE,
      requirement: NATURAL_SIZE,
      architecture: NATURAL_SIZE,
      mindmap: NATURAL_SIZE,
      gitGraph: NATURAL_SIZE,
      c4: NATURAL_SIZE,
      sankey: NATURAL_SIZE,
      packet: NATURAL_SIZE,
      block: NATURAL_SIZE,
      radar: NATURAL_SIZE,
      quadrantChart: NATURAL_SIZE,
      xyChart: NATURAL_SIZE,
    } satisfies MermaidConfig);
    initialized = true;
  }
  try {
    await mermaid.parse(source);
    const { svg } = await mermaid.render(`glass-diagram-${++drawn}`, source);
    return svg;
  } catch (error) {
    throw withSourceLine(error, frontmatterLines(source));
  }
};

(window as Window & { [DIAGRAM_SCRIPT_GLOBAL]?: DrawDiagram })[DIAGRAM_SCRIPT_GLOBAL] = draw;
