import { h } from 'preact';
import htm from 'htm';
import type { ComponentChildren, VNode } from 'preact';
import { isExternalHref } from '../src/glass-links.js';

type Child = ComponentChildren;
type Props = Record<string, unknown>;
const clean = (c: Child): Child => (Array.isArray(c) ? c.map(clean) : c === '' ? null : c);
const hh = (type: Parameters<typeof h>[0], props: Props | null, ...children: Child[]) =>
  h(type as never, (type === 'a' && props ? externalLinkProps(props, children) : props) as never, ...children.map(clean));

export const html = htm.bind(hh);

export type Children = ComponentChildren;

const ARROW = '↗';

export function externalLinkProps(props: Props, children: Child[]): Props {
  const origin = globalThis.location?.origin;
  if (typeof props.href !== 'string' || !origin || !isExternalHref(props.href, origin)) return props;
  const marked = labelShowsArrow(children) ? props.class : [props.class, 'extlink'].filter(Boolean).join(' ');
  return { ...props, class: marked, target: '_blank', rel: 'noopener noreferrer' };
}

function labelShowsArrow(children: Child): boolean {
  if (typeof children === 'string') return children.includes(ARROW);
  if (Array.isArray(children)) return children.some(labelShowsArrow);
  if (children && typeof children === 'object' && 'props' in children) {
    const props = (children as VNode<{ children?: Child; class?: string }>).props;
    if (typeof props.class === 'string' && props.class.split(' ').includes('openicon')) return true;
    return labelShowsArrow(props.children);
  }
  return false;
}
