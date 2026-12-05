import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { diagramDrawer, diagramErrorLine, fitToBox } from '../diagrams.js';
import type { Children } from '../html.js';
import { html } from '../html.js';
import { Button } from './button.js';
import { DiagramViewer } from './diagram-viewer.js';

type Drawing = { state: 'drawing' } | { state: 'drawn'; svg: string } | { state: 'failed'; error: string };

function FittedDiagram({ svg }: { svg: string }): Children {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const drawn = box.current?.querySelector('svg');
    if (drawn) fitToBox(drawn);
  }, [svg]);
  return html`<div ref=${box} class="mddiagram-fit" dangerouslySetInnerHTML=${{ __html: svg }}></div>`;
}

export function Diagram({ source, code }: { source: string; code: (text: string) => Children }): Children {
  const draw = diagramDrawer();
  const [drawing, setDrawing] = useState<Drawing>({ state: 'drawing' });
  const [showSource, setShowSource] = useState(false);
  const [fullPage, setFullPage] = useState(false);
  useEffect(() => {
    if (!draw) return;
    let current = true;
    setDrawing({ state: 'drawing' });
    draw(source).then(
      (svg) => current && setDrawing({ state: 'drawn', svg }),
      (error: unknown) => current && setDrawing({ state: 'failed', error: diagramErrorLine(error) }),
    );
    return () => {
      current = false;
    };
  }, [draw, source]);
  if (!draw) return code(source);
  if (drawing.state === 'failed')
    return html`<div class="mddiagram failed">${code(source)}<p class="mddiagram-error" role="alert">${drawing.error}</p></div>`;
  if (drawing.state === 'drawing') return html`<div class="mddiagram drawing" aria-busy="true">${code(source)}</div>`;
  const toggle = (event: Event) => {
    event.stopPropagation();
    setShowSource(!showSource);
  };
  const openFullPage = (event: Event) => {
    event.stopPropagation();
    setFullPage(true);
  };
  return html`<div class="mddiagram drawn">
    <div class="mddiagram-bar">
      <${Button} class="mddiagram-toggle" pressed=${showSource} onClick=${toggle}>Source<//>
      <${Button} class="mddiagram-expand" onClick=${openFullPage}>Full page<//>
    </div>
    ${showSource ? code(source) : html`<${FittedDiagram} svg=${drawing.svg} />`}
    ${fullPage && html`<${DiagramViewer} svg=${drawing.svg} onClose=${() => setFullPage(false)} />`}
  </div>`;
}
