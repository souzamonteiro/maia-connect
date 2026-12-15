export const ALLOWED_MEDIA_MIMES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'audio/ogg',
  'audio/mpeg',
  'video/mp4',
  'text/plain'
]);

export interface MimeInspectionResult {
  detectedMime: string | null;
  allowed: boolean;
  reason: string | null;
}

/**
 * Inspects raw magic bytes rather than trusting declared Content-Type or filename extensions (T10).
 * Explicitly rejects executables (ELF, PE/MZ, Mach-O), scripts, HTML, and SVG.
 */
export function inspectMagicBytes(buf: Buffer, declaredMime?: string | null): MimeInspectionResult {
  if (buf.length === 0) {
    return { detectedMime: null, allowed: false, reason: 'EMPTY_FILE' };
  }

  // Reject executables immediately
  if (buf.length >= 4 && buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46) {
    return { detectedMime: 'application/x-elf', allowed: false, reason: 'EXECUTABLE_BLOCKED' };
  }
  if (buf.length >= 2 && buf[0] === 0x4d && buf[1] === 0x5a) {
    return { detectedMime: 'application/x-dosexec', allowed: false, reason: 'EXECUTABLE_BLOCKED' };
  }
  if (
    buf.length >= 4 &&
    ((buf[0] === 0xfe && buf[1] === 0xed && buf[2] === 0xfa && (buf[3] === 0xce || buf[3] === 0xcf)) ||
      (buf[0] === 0xcf && buf[1] === 0xfa && buf[2] === 0xed && buf[3] === 0xfe))
  ) {
    return { detectedMime: 'application/x-mach-binary', allowed: false, reason: 'EXECUTABLE_BLOCKED' };
  }

  let detectedMime: string | null = null;

  // PDF: %PDF-
  if (buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-') {
    detectedMime = 'application/pdf';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  else if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    detectedMime = 'image/png';
  }
  // JPEG: FF D8 FF
  else if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    detectedMime = 'image/jpeg';
  }
  // GIF: GIF87a or GIF89a
  else if (
    buf.length >= 6 &&
    (buf.subarray(0, 6).toString('ascii') === 'GIF87a' || buf.subarray(0, 6).toString('ascii') === 'GIF89a')
  ) {
    detectedMime = 'image/gif';
  }
  // WebP: RIFF....WEBP
  else if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    detectedMime = 'image/webp';
  }
  // OGG: OggS
  else if (buf.length >= 4 && buf.subarray(0, 4).toString('ascii') === 'OggS') {
    detectedMime = 'audio/ogg';
  }
  // MP3: ID3 or frame sync FF FB / FF F3 / FF F2
  else if (
    (buf.length >= 3 && buf.subarray(0, 3).toString('ascii') === 'ID3') ||
    (buf.length >= 2 && buf[0] === 0xff && (buf[1] === 0xfb || buf[1] === 0xf3 || buf[1] === 0xf2))
  ) {
    detectedMime = 'audio/mpeg';
  }
  // MP4: ....ftyp
  else if (buf.length >= 8 && buf.subarray(4, 8).toString('ascii') === 'ftyp') {
    detectedMime = 'video/mp4';
  }
  // Plain text (strictly printable UTF-8 without HTML/SVG/shebang active payloads)
  else if (isSafePlainText(buf)) {
    const head = buf.subarray(0, Math.min(buf.length, 512)).toString('utf8').trimStart().toLowerCase();
    if (
      head.startsWith('#!') ||
      head.includes('<html') ||
      head.includes('<!doctype html') ||
      head.includes('<script') ||
      head.includes('<svg')
    ) {
      return { detectedMime: 'text/html', allowed: false, reason: 'ACTIVE_SCRIPT_OR_HTML_BLOCKED' };
    }
    detectedMime = 'text/plain';
  }

  if (!detectedMime || !ALLOWED_MEDIA_MIMES.has(detectedMime)) {
    return { detectedMime, allowed: false, reason: 'UNSUPPORTED_OR_UNKNOWN_MIME' };
  }

  if (declaredMime) {
    const normalizedDeclared = declaredMime.split(';')[0]?.trim().toLowerCase() ?? '';
    const equivalent =
      normalizedDeclared === detectedMime ||
      (normalizedDeclared === 'image/jpg' && detectedMime === 'image/jpeg') ||
      (normalizedDeclared === 'text/csv' && detectedMime === 'text/plain');
    if (normalizedDeclared && !equivalent) {
      return {
        detectedMime,
        allowed: false,
        reason: `MIME_MISMATCH:${normalizedDeclared}_VS_${detectedMime}`
      };
    }
  }

  return { detectedMime, allowed: true, reason: null };
}

function isSafePlainText(buf: Buffer): boolean {
  const sample = buf.subarray(0, Math.min(buf.length, 2048));
  for (const byte of sample) {
    if (byte === 0) return false;
    if (byte < 0x09 || (byte > 0x0d && byte < 0x20)) return false;
  }
  return true;
}
