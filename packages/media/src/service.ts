import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import {
  ForbiddenError,
  ValidationError,
  type MediaAttachment,
  type MediaScanStatus,
  type TransportProvider
} from '@maia/domain';
import { MediaRepository, type SqliteDatabase } from '@maia/persistence';
import { inspectMagicBytes } from './mime.js';
import { ClamAvScanner, type MalwareScanner } from './scanner.js';
import { createSignedMediaToken, verifySignedMediaToken, type SignedMediaClaims } from './signing.js';

export interface MediaPipelineConfig {
  storageDir: string;
  signingSecret: string;
  maxBytes?: number;
  signedUrlTtlSeconds?: number;
  scanner?: MalwareScanner;
}

/**
 * Fail-closed attachment pipeline (T10 / docs/08-SECURITY.md):
 * - Enforces byte size limit before disk persistence
 * - Sniffs real magic bytes and rejects executables, scripts, HTML, SVG, or MIME mismatches
 * - Isolates clean vs quarantined storage outside the web root with randomized UUID filenames
 * - Requires MalwareScanner CLEAN verdict; scanner outage or infection quarantines fail-closed
 * - Serves clean attachments only through short-lived HMAC-signed URLs scoped to tenant and user
 */
export class MediaPipelineService {
  private readonly repo: MediaRepository;
  private readonly storageDir: string;
  private readonly signingSecret: string;
  private readonly maxBytes: number;
  private readonly signedUrlTtlSeconds: number;
  private readonly scanner: MalwareScanner;

  constructor(sqlite: SqliteDatabase, config: MediaPipelineConfig) {
    this.repo = new MediaRepository(sqlite);
    this.storageDir = resolve(config.storageDir);
    this.signingSecret = config.signingSecret;
    this.maxBytes = config.maxBytes ?? 10 * 1024 * 1024;
    this.signedUrlTtlSeconds = config.signedUrlTtlSeconds ?? 60;
    this.scanner = config.scanner ?? new ClamAvScanner();

    mkdirSync(join(this.storageDir, 'clean'), { recursive: true, mode: 0o750 });
    mkdirSync(join(this.storageDir, 'quarantine'), { recursive: true, mode: 0o750 });
  }

  async ingestBuffer(params: {
    tenantId: string;
    conversationId: string;
    messageId?: string | null;
    provider: TransportProvider;
    providerMediaId?: string | null;
    filename: string;
    declaredMime?: string | null;
    buffer: Buffer;
  }): Promise<MediaAttachment> {
    if (params.buffer.length === 0) {
      throw new ValidationError('Attachment buffer cannot be empty', 'MEDIA_EMPTY');
    }
    if (params.buffer.length > this.maxBytes) {
      throw new ValidationError(
        `Attachment exceeds maximum allowed size (${this.maxBytes} bytes)`,
        'MEDIA_TOO_LARGE'
      );
    }

    const safeName = sanitizeFilename(params.filename);
    const sha256 = createHash('sha256').update(params.buffer).digest('hex');
    const id = randomUUID();
    const inspection = inspectMagicBytes(params.buffer, params.declaredMime);

    let scanStatus: MediaScanStatus;
    let scanDetail: string | null = null;
    let quarantineReason: string | null = null;
    let bucket: 'clean' | 'quarantine' = 'quarantine';

    if (!inspection.allowed) {
      scanStatus = 'QUARANTINED';
      quarantineReason = inspection.reason ?? 'UNSAFE_MIME';
      scanDetail = `Magic-byte check rejected (${quarantineReason})`;
    } else {
      const verdict = await this.scanner.scan(params.buffer);
      if (verdict.status === 'CLEAN') {
        scanStatus = 'CLEAN';
        scanDetail = verdict.detail ?? 'OK';
        bucket = 'clean';
      } else if (verdict.status === 'INFECTED') {
        scanStatus = 'INFECTED';
        quarantineReason = `MALWARE_DETECTED:${verdict.signature ?? 'UNKNOWN'}`;
        scanDetail = verdict.detail ?? quarantineReason;
      } else {
        // Fail-closed: scanner unavailable keeps attachment quarantined and unservable
        scanStatus = 'QUARANTINED';
        quarantineReason = 'SCANNER_UNAVAILABLE_FAIL_CLOSED';
        scanDetail = verdict.detail ?? 'SCANNER_UNAVAILABLE';
      }
    }

    const relPath = `${bucket}/${params.tenantId}/${id}.bin`;
    const fullPath = this.resolveSafeStoragePath(relPath);
    mkdirSync(resolve(fullPath, '..'), { recursive: true, mode: 0o750 });
    writeFileSync(fullPath, params.buffer, { mode: 0o640 });

    return this.repo.create({
      id,
      tenantId: params.tenantId,
      conversationId: params.conversationId,
      messageId: params.messageId ?? null,
      provider: params.provider,
      providerMediaId: params.providerMediaId ?? null,
      filename: safeName,
      declaredMime: params.declaredMime ?? null,
      detectedMime: inspection.detectedMime,
      sizeBytes: params.buffer.length,
      sha256,
      storageRelPath: relPath,
      scanStatus,
      scanDetail,
      quarantineReason
    });
  }

  listByConversation(tenantId: string, conversationId: string): MediaAttachment[] {
    return this.repo.listByConversation(tenantId, conversationId);
  }

  getById(tenantId: string, attachmentId: string): MediaAttachment {
    return this.repo.getById(tenantId, attachmentId);
  }

  issueSignedDownloadUrl(params: {
    tenantId: string;
    attachmentId: string;
    userId: string;
    ttlSeconds?: number;
  }): { url: string; token: string; expiresAt: string; attachment: MediaAttachment } {
    const attachment = this.repo.getById(params.tenantId, params.attachmentId);
    if (attachment.scanStatus !== 'CLEAN') {
      throw new ForbiddenError(
        `Attachment is not downloadable (scan_status=${attachment.scanStatus})`,
        'MEDIA_QUARANTINED'
      );
    }
    const { token, expiresAt } = createSignedMediaToken(
      { tenantId: params.tenantId, attachmentId: attachment.id, userId: params.userId },
      this.signingSecret,
      params.ttlSeconds ?? this.signedUrlTtlSeconds
    );
    return {
      url: `/v1/media/${encodeURIComponent(attachment.id)}/download?token=${encodeURIComponent(token)}`,
      token,
      expiresAt,
      attachment
    };
  }

  verifyAndReadCleanAttachment(
    attachmentId: string,
    token: string,
    nowMs = Date.now()
  ): { attachment: MediaAttachment; buffer: Buffer; claims: SignedMediaClaims } {
    const claims = verifySignedMediaToken(token, this.signingSecret, nowMs);
    if (!claims || claims.attachmentId !== attachmentId) {
      throw new ForbiddenError('Invalid or expired media download token', 'MEDIA_TOKEN_INVALID');
    }

    const attachment = this.repo.getById(claims.tenantId, attachmentId);
    if (attachment.scanStatus !== 'CLEAN') {
      throw new ForbiddenError('Attachment is quarantined and cannot be served', 'MEDIA_QUARANTINED');
    }

    const fullPath = this.resolveSafeStoragePath(attachment.storageRelPath);
    if (!existsSync(fullPath)) {
      throw new ForbiddenError('Attachment file missing from isolated storage', 'MEDIA_MISSING');
    }

    return {
      attachment,
      buffer: readFileSync(fullPath),
      claims
    };
  }

  private resolveSafeStoragePath(relPath: string): string {
    const target = resolve(this.storageDir, relPath);
    if (!target.startsWith(`${this.storageDir}/`)) {
      throw new ForbiddenError('Invalid storage path traversal attempt', 'MEDIA_PATH_INVALID');
    }
    return target;
  }
}

function sanitizeFilename(raw: string): string {
  const base = basename(raw.trim() || 'attachment.bin').replace(/[^a-zA-Z0-9._-]/g, '_');
  return base.slice(0, 120) || 'attachment.bin';
}
