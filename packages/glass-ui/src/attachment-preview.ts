export type AttachmentPreviewKind = 'image' | 'markdown' | 'text';

interface KnownAttachmentType {
  preview?: AttachmentPreviewKind;
  contentType: string;
}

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

const UNKNOWN_ATTACHMENT_TYPE = 'application/octet-stream';

export const ATTACHMENT_PREVIEW_MAX_BYTES = 1024 * 1024;

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot).toLowerCase() : '';
}

export function attachmentPreviewKind(name: string): AttachmentPreviewKind | undefined {
  return KNOWN_ATTACHMENT_TYPES[extensionOf(name)]?.preview;
}

export function attachmentContentType(name: string): string {
  return KNOWN_ATTACHMENT_TYPES[extensionOf(name)]?.contentType ?? UNKNOWN_ATTACHMENT_TYPE;
}

export function attachmentDownloadDisposition(name: string): string {
  const asciiNameForOldBrowsers = name.replace(/[^\x20-\x7e]|["\\]/g, '_');
  return `attachment; filename="${asciiNameForOldBrowsers}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}
