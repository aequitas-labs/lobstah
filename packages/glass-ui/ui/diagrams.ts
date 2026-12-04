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

export function diagramErrorLine(error: unknown): string {
  if (error instanceof DiagramToolMissing) return 'Diagrams couldn’t load. Reload the page to try again.';
  const message = error instanceof Error ? error.message : String(error ?? '');
  const line = /\bline (\d+)\b/i.exec(message)?.[1];
  return line ? `This diagram couldn’t be drawn: there’s an error on line ${line}.` : 'This diagram couldn’t be drawn.';
}
