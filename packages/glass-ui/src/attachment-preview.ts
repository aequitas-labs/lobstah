/**
 * How the glass opens a card's attachment, decided by its name alone: the
 * server picks the content type it sends from this, and the page picks
 * whether a click previews the file inside the card or downloads it.
 * Only types the glass can show safely are previewable; HTML, SVG and
 * anything unknown go out as plain bytes and download.
 */

/** How an attachment previews inside a card: as an image, as Markdown, or as plain text. */
export type AttachmentPreviewKind = 'image' | 'markdown' | 'text';

/** One extension the glass knows: what it previews as, if at all, and the content type it is served with. */
interface KnownAttachmentType {
  preview?: AttachmentPreviewKind;
  contentType: string;
}

/** Every extension the glass serves as its own type. Anything else is `application/octet-stream`. */
const KNOWN_ATTACHMENT_TYPES: Record<string, KnownAttachmentType> = {
  '.png': { preview: 'image', contentType: 'image/png' },
  '.jpg': { preview: 'image', contentType: 'image/jpeg' },
  '.jpeg': { preview: 'image', contentType: 'image/jpeg' },
  '.gif': { preview: 'image', contentType: 'image/gif' },
  '.webp': { preview: 'image', contentType: 'image/webp' },
  '.md': { preview: 'markdown', contentType: 'text/markdown; charset=utf-8' },
  '.markdown': { preview: 'markdown', contentType: 'text/markdown; charset=utf-8' },
  '.txt': { preview: 'text', contentType: 'text/plain; charset=utf-8' },
  '.log': { preview: 'text', contentType: 'text/plain; charset=utf-8' },
  '.csv': { preview: 'text', contentType: 'text/csv; charset=utf-8' },
  '.json': { preview: 'text', contentType: 'application/json; charset=utf-8' },
  '.pdf': { contentType: 'application/pdf' },
};

/** The content type for an attachment that is not one the glass knows. */
const UNKNOWN_ATTACHMENT_TYPE = 'application/octet-stream';

/** The largest text or Markdown attachment the card previews; a larger one downloads. */
export const ATTACHMENT_PREVIEW_MAX_BYTES = 1024 * 1024;

/** The lower-cased extension of a file name, with its dot, or '' when it has none. */
function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot).toLowerCase() : '';
}

/** How the attachment named `name` previews in a card, or undefined when it only downloads. */
export function attachmentPreviewKind(name: string): AttachmentPreviewKind | undefined {
  return KNOWN_ATTACHMENT_TYPES[extensionOf(name)]?.preview;
}

/** The content type the glass serves the attachment named `name` with. */
export function attachmentContentType(name: string): string {
  return KNOWN_ATTACHMENT_TYPES[extensionOf(name)]?.contentType ?? UNKNOWN_ATTACHMENT_TYPE;
}

/**
 * The `Content-Disposition` value that makes a browser save `name` as a
 * download: a plain ASCII `filename` for old browsers, and the exact name
 * as RFC 5987 `filename*`.
 */
export function attachmentDownloadDisposition(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}
