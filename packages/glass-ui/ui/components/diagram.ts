import { useEffect, useState } from 'preact/hooks';
import { diagramDrawer, diagramErrorLine } from '../diagrams.js';
import type { Children } from '../html.js';
import { html } from '../html.js';
import { Button } from './button.js';

type Drawing = { state: 'drawing' } | { state: 'drawn'; svg: string } | { state: 'failed'; error: string };

export function Diagram({ source, code }: { source: string; code: (text: string) => Children }): Children {
  const draw = diagramDrawer();
  const [drawing, setDrawing] = useState<Drawing>({ state: 'drawing' });
  const [showSource, setShowSource] = useState(false);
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
  return html`<div class="mddiagram drawn">
    <div class="mddiagram-bar"><${Button} class="mddiagram-toggle" pressed=${showSource} onClick=${toggle}>Source<//></div>
    ${showSource ? code(source) : html`<div class="mddiagram-scroll" dangerouslySetInnerHTML=${{ __html: drawing.svg }}></div>`}
  </div>`;
}
