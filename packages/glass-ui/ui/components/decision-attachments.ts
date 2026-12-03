import type { Attachment } from '@lobstah/core';
import { useEffect, useState } from 'preact/hooks';
import { ATTACHMENT_PREVIEW_MAX_BYTES, attachmentPreviewKind } from '../../src/attachment-preview.js';
import type { AttachmentPreviewKind } from '../../src/attachment-preview.js';
import { fileUrl } from '../backend.js';
import { html } from '../html.js';
import type { Children } from '../html.js';
import { ImageThumb } from './common.js';
import { Markdown } from './report.js';

export function DecisionAttachments({ cardKey, files }: { cardKey: string; files: readonly Attachment[] }): Children {
  if (!files.length) return null;
  return html`<div class="dfiles">${files.map((file) => html`<${DecisionAttachmentRow} key=${file.name} cardKey=${cardKey} file=${file} />`)}</div>`;
}

export function decisionAttachmentPreview(file: Attachment): AttachmentPreviewKind | undefined {
  const kind = attachmentPreviewKind(file.name);
  return kind && kind !== 'image' && file.bytes > ATTACHMENT_PREVIEW_MAX_BYTES ? undefined : kind;
}

const browserOwnsClick = (e: MouseEvent): boolean => e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey;

function DecisionAttachmentRow({ cardKey, file }: { cardKey: string; file: Attachment }): Children {
  const url = fileUrl({ kind: 'decision', key: cardKey }, file.name);
  const preview = url ? decisionAttachmentPreview(file) : undefined;
  const [open, setOpen] = useState(preview === 'image');
  const toggle = (e: MouseEvent) => {
    e.stopPropagation();
    if (browserOwnsClick(e)) return;
    e.preventDefault();
    setOpen(!open);
  };
  const name = !url
    ? html`<span class="dfile-name">${file.name}</span>`
    : preview
      ? html`<a class="dfile-name" href=${url} target="_blank" rel="noopener" aria-expanded=${open} onClick=${toggle}>${file.name}</a>`
      : html`<a class="dfile-name" href=${url} download=${file.name} onClick=${(e: Event) => e.stopPropagation()}>${file.name}</a>`;
  return html`<div class="dfile">
    <div>${name} <span class="dim">· ${file.type} · ${file.bytes} bytes</span></div>
    <div class="dfile-path dim">${file.path}</div>
    ${open && preview && html`<${AttachmentPreview} cardKey=${cardKey} url=${url} name=${file.name} kind=${preview} />`}
  </div>`;
}

type LoadedText = { state: 'loading' } | { state: 'loaded'; text: string } | { state: 'failed' };

function AttachmentPreview({
  cardKey,
  url,
  name,
  kind,
}: {
  cardKey: string;
  url: string;
  name: string;
  kind: AttachmentPreviewKind;
}): Children {
  const [loaded, setLoaded] = useState<LoadedText>({ state: 'loading' });
  useEffect(() => {
    if (kind === 'image') return;
    let live = true;
    setLoaded({ state: 'loading' });
    fetch(url, { cache: 'no-store' })
      .then(async (r) => (r.ok ? { state: 'loaded' as const, text: await r.text() } : { state: 'failed' as const }))
      .catch((): LoadedText => ({ state: 'failed' }))
      .then((next) => live && setLoaded(next));
    return () => {
      live = false;
    };
  }, [url, kind]);
  if (kind === 'image') return html`<div class="dfile-preview">${ImageThumb(url, name, 'dimg')}</div>`;
  if (loaded.state === 'loading') return html`<div class="dfile-preview dim">Loading…</div>`;
  if (loaded.state === 'failed')
    return html`<div class="dfile-preview bad">Couldn't open this file. Try again, or open it in a new tab.</div>`;
  return html`<div class="dfile-preview">${
    kind === 'markdown'
      ? html`<${Markdown} text=${loaded.text} readOnly fileUrl=${(file: string) => fileUrl({ kind: 'decision', key: cardKey }, file)} />`
      : html`<pre class="dfile-text">${loaded.text}</pre>`
  }</div>`;
}
