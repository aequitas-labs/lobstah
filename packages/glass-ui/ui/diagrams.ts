export type DrawDiagram = (source: string) => Promise<string>;

export const DIAGRAM_SCRIPT_GLOBAL = 'lobstahDrawMermaid';

export class DiagramToolMissing extends Error {}

let current: DrawDiagram | undefined;

export function setDiagramDrawer(draw: DrawDiagram | undefined): void {
  current = draw;
}

export const diagramDrawer = (): DrawDiagram | undefined => current;

type DiagramWindow = Window & { [DIAGRAM_SCRIPT_GLOBAL]?: DrawDiagram };

export function drawerFromScript(src: string): DrawDiagram {
  let loading: Promise<DrawDiagram> | undefined;
  const load = (): Promise<DrawDiagram> =>
    new Promise((resolve, reject) => {
      const loaded = (window as DiagramWindow)[DIAGRAM_SCRIPT_GLOBAL];
      if (loaded) return resolve(loaded);
      const script = document.createElement('script');
      script.src = src;
      script.async = true;
      script.onload = () => {
        const draw = (window as DiagramWindow)[DIAGRAM_SCRIPT_GLOBAL];
        if (draw) resolve(draw);
        else reject(new DiagramToolMissing(src));
      };
      script.onerror = () => {
        script.remove();
        reject(new DiagramToolMissing(src));
      };
      document.head.appendChild(script);
    });
  return async (source) => {
    loading ??= load().catch((error: unknown) => {
      loading = undefined;
      throw error;
    });
    return (await loading)(source);
  };
}

export interface Size {
  width: number;
  height: number;
}

export interface View {
  scale: number;
  x: number;
  y: number;
}

export const MIN_SCALE = 0.1;
export const MAX_SCALE = 8;

export function naturalSize(svg: Element): Size | undefined {
  const [, , width, height] = (svg.getAttribute('viewBox') ?? '').split(/[\s,]+/).map(Number);
  if (width! > 0 && height! > 0) return { width: width!, height: height! };
  const attributeWidth = parseFloat(svg.getAttribute('width') ?? '');
  const attributeHeight = parseFloat(svg.getAttribute('height') ?? '');
  return attributeWidth > 0 && attributeHeight > 0 ? { width: attributeWidth, height: attributeHeight } : undefined;
}

export function fitToBox(svg: SVGSVGElement): void {
  const natural = naturalSize(svg);
  if (!natural) return;
  svg.setAttribute('width', '100%');
  svg.removeAttribute('height');
  svg.style.maxWidth = `${natural.width}px`;
}

export function atNaturalSize(svg: SVGSVGElement): Size | undefined {
  const natural = naturalSize(svg);
  if (!natural) return undefined;
  svg.setAttribute('width', String(natural.width));
  svg.setAttribute('height', String(natural.height));
  svg.style.maxWidth = 'none';
  return natural;
}

export function withDistinctIds(svg: string, suffix: string): string {
  const id = /^\s*<svg\b[^>]*\sid="([^"]+)"/.exec(svg)?.[1];
  return id ? svg.split(id).join(`${id}-${suffix}`) : svg;
}

const clampScale = (scale: number) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));

export function fitView(diagram: Size, stage: Size, margin = 16): View {
  const room = { width: stage.width - 2 * margin, height: stage.height - 2 * margin };
  if (room.width <= 0 || room.height <= 0) return { scale: 1, x: 0, y: 0 };
  const scale = clampScale(Math.min(1, room.width / diagram.width, room.height / diagram.height));
  return { scale, x: (stage.width - diagram.width * scale) / 2, y: (stage.height - diagram.height * scale) / 2 };
}

export function zoomAround(view: View, factor: number, x: number, y: number): View {
  const scale = clampScale(view.scale * factor);
  const ratio = scale / view.scale;
  return { scale, x: x - (x - view.x) * ratio, y: y - (y - view.y) * ratio };
}

export function diagramErrorLine(error: unknown): string {
  if (error instanceof DiagramToolMissing) return 'Diagrams couldn’t load. Reload the page to try again.';
  const message = error instanceof Error ? error.message : String(error ?? '');
  const line = /\bline (\d+)\b/i.exec(message)?.[1];
  return line ? `This diagram couldn’t be drawn: there’s an error on line ${line}.` : 'This diagram couldn’t be drawn.';
}
