import { createPortal } from 'preact/compat';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { atNaturalSize, fitView, withDistinctIds, zoomAround } from '../diagrams.js';
import type { Size, View } from '../diagrams.js';
import type { Children } from '../html.js';
import { html } from '../html.js';
import { usePhoneBack } from '../overlay-history.js';
import { Button } from './button.js';

const BUTTON_STEP = 1.25;
const WHEEL_ZOOM_RATE = 0.01;

type Point = { x: number; y: number };

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const midpoint = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

type GestureEvent = Event & { scale: number; clientX: number; clientY: number };

export function DiagramViewer({ svg, onClose }: { svg: string; onClose: () => void }): Children {
  const root = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const natural = useRef<Size>();
  const [view, setView] = useState<View>({ scale: 1, x: 0, y: 0 });
  const viewNow = useRef(view);
  const show = (next: View) => {
    viewNow.current = next;
    setView(next);
  };
  const pointers = useRef(new Map<number, Point>());
  const pinch = useRef<{ distance: number; at: Point } | null>(null);
  const gestureScale = useRef(1);
  const [markup] = useState(() => withDistinctIds(svg, 'full'));
  usePhoneBack(onClose);

  const stageSize = (): Size => ({ width: stage.current?.clientWidth ?? 0, height: stage.current?.clientHeight ?? 0 });
  const stagePoint = (clientX: number, clientY: number): Point => {
    const box = stage.current?.getBoundingClientRect();
    return { x: clientX - (box?.left ?? 0), y: clientY - (box?.top ?? 0) };
  };
  const fit = () => natural.current && show(fitView(natural.current, stageSize()));
  const zoomCentre = (factor: number) => {
    const size = stageSize();
    show(zoomAround(viewNow.current, factor, size.width / 2, size.height / 2));
  };

  useLayoutEffect(() => {
    const drawn = canvas.current?.querySelector('svg');
    if (drawn) natural.current = atNaturalSize(drawn);
    fit();
  }, []);

  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    root.current?.querySelector<HTMLButtonElement>('.dviewer-close')?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        onClose();
        return;
      }
      if (event.key === 'Tab') {
        const controls = [...(root.current?.querySelectorAll<HTMLElement>('button') ?? [])];
        const first = controls[0],
          last = controls[controls.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      event.stopImmediatePropagation();
      const zoom = event.key === '+' || event.key === '=' ? BUTTON_STEP : event.key === '-' ? 1 / BUTTON_STEP : 0;
      if (zoom) zoomCentre(zoom);
      else if (event.key === '0') fit();
      else return;
      event.preventDefault();
    };
    const gestureStart = (event: Event) => {
      event.preventDefault();
      gestureScale.current = 1;
    };
    const gestureChange = (event: Event) => {
      const gesture = event as GestureEvent;
      event.preventDefault();
      const at = stagePoint(gesture.clientX, gesture.clientY);
      show(zoomAround(viewNow.current, gesture.scale / gestureScale.current, at.x, at.y));
      gestureScale.current = gesture.scale;
    };
    const surface = stage.current;
    document.addEventListener('keydown', key, true);
    surface?.addEventListener('gesturestart', gestureStart);
    surface?.addEventListener('gesturechange', gestureChange);
    window.addEventListener('resize', fit);
    return () => {
      document.removeEventListener('keydown', key, true);
      surface?.removeEventListener('gesturestart', gestureStart);
      surface?.removeEventListener('gesturechange', gestureChange);
      window.removeEventListener('resize', fit);
      document.body.style.overflow = overflow;
      if (back && document.contains(back)) back.focus();
    };
  }, []);

  const wheel = (event: WheelEvent) => {
    event.preventDefault();
    if (event.ctrlKey || event.metaKey) {
      const at = stagePoint(event.clientX, event.clientY);
      show(zoomAround(viewNow.current, Math.exp(-event.deltaY * WHEEL_ZOOM_RATE), at.x, at.y));
    } else {
      const { scale, x, y } = viewNow.current;
      show({ scale, x: x - event.deltaX, y: y - event.deltaY });
    }
  };
  const pointerDown = (event: PointerEvent) => {
    (event.currentTarget as Element).setPointerCapture?.(event.pointerId);
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()] as [Point, Point];
      pinch.current = { distance: distance(a, b), at: midpoint(a, b) };
    }
  };
  const pointerMove = (event: PointerEvent) => {
    const previous = pointers.current.get(event.pointerId);
    if (!previous) return;
    const now = { x: event.clientX, y: event.clientY };
    pointers.current.set(event.pointerId, now);
    const current = viewNow.current;
    if (pointers.current.size === 2 && pinch.current) {
      const [a, b] = [...pointers.current.values()] as [Point, Point];
      const span = distance(a, b);
      const at = midpoint(a, b);
      const anchor = stagePoint(at.x, at.y);
      const zoomed = zoomAround(current, span / pinch.current.distance, anchor.x, anchor.y);
      show({ ...zoomed, x: zoomed.x + at.x - pinch.current.at.x, y: zoomed.y + at.y - pinch.current.at.y });
      pinch.current = { distance: span, at };
    } else if (pointers.current.size === 1) {
      show({ ...current, x: current.x + now.x - previous.x, y: current.y + now.y - previous.y });
    }
  };
  const pointerUp = (event: PointerEvent) => {
    pointers.current.delete(event.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
  };

  return createPortal(
    html`<div ref=${root} class="dviewer" role="dialog" aria-modal="true" aria-label="Diagram, full page">
      <div class="dviewer-bar">
        <${Button} variant="icon" class="dviewer-out" label="Zoom out" onClick=${() => zoomCentre(1 / BUTTON_STEP)}>−<//>
        <span class="dviewer-zoom" aria-live="polite">${Math.round(view.scale * 100)}%</span>
        <${Button} variant="icon" class="dviewer-in" label="Zoom in" onClick=${() => zoomCentre(BUTTON_STEP)}>+<//>
        <${Button} class="dviewer-fit" onClick=${fit}>Fit<//>
        <${Button} variant="icon" class="dviewer-close" label="Close full page" onClick=${onClose}>×<//>
      </div>
      <div
        ref=${stage}
        class="dviewer-stage"
        onWheel=${wheel}
        onPointerDown=${pointerDown}
        onPointerMove=${pointerMove}
        onPointerUp=${pointerUp}
        onPointerCancel=${pointerUp}
      >
        <div
          ref=${canvas}
          class="dviewer-canvas"
          style=${{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}
          dangerouslySetInnerHTML=${{ __html: markup }}
        ></div>
      </div>
    </div>`,
    document.body,
  );
}
