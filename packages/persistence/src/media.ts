import { randomUUID } from 'node:crypto';
import {
  NotFoundError,
  type MediaAttachment,
  type MediaScanStatus,
  type TransportProvider
} from '@maia/domain';
import type { SqliteDatabase } from './database.js';

export class MediaRepository {
  constructor(private readonly sqlite: SqliteDatabase) {}

  create(params: {
    id?: string;
    tenantId: string;
    conversationId: string;
    messageId?: string | null;
    provider: TransportProvider;
    providerMediaId?: string | null;
    filename: string;
    declaredMime: string | null;
    detectedMime: string | null;
    sizeBytes: number;
    sha256: string;
    storageRelPath: string;
    scanStatus: MediaScanStatus;
    scanDetail?: string | null;
    quarantineReason?: string | null;
  }): MediaAttachment {
    const id = params.id ?? randomUUID();
    const now = new Date().toISOString();
    this.sqlite.db
      .prepare(
        `INSERT INTO media_attachments (
          id, tenant_id, conversation_id, message_id, provider, provider_media_id,
          filename, declared_mime, detected_mime, size_bytes, sha256,
          storage_rel_path, scan_status, scan_detail, quarantine_reason,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        params.tenantId,
        params.conversationId,
        params.messageId ?? null,
        params.provider,
        params.providerMediaId ?? null,
        params.filename,
        params.declaredMime,
        params.detectedMime,
        params.sizeBytes,
        params.sha256,
        params.storageRelPath,
        params.scanStatus,
        params.scanDetail ?? null,
        params.quarantineReason ?? null,
        now,
        now
      );

    return this.getById(params.tenantId, id);
  }

  getById(tenantId: string, attachmentId: string): MediaAttachment {
    const row = this.sqlite.db
      .prepare(`SELECT * FROM media_attachments WHERE tenant_id = ? AND id = ?`)
      .get(tenantId, attachmentId) as Record<string, unknown> | undefined;
    if (!row) {
      throw new NotFoundError('Media attachment not found', 'MEDIA_NOT_FOUND');
    }
    return mapMedia(row);
  }

  listByConversation(tenantId: string, conversationId: string): MediaAttachment[] {
    const rows = this.sqlite.db
      .prepare(
        `SELECT * FROM media_attachments
         WHERE tenant_id = ? AND conversation_id = ?
         ORDER BY created_at DESC`
      )
      .all(tenantId, conversationId) as Array<Record<string, unknown>>;
    return rows.map(mapMedia);
  }
}

function mapMedia(row: Record<string, unknown>): MediaAttachment {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    conversationId: String(row.conversation_id),
    messageId: row.message_id ? String(row.message_id) : null,
    provider: row.provider as TransportProvider,
    providerMediaId: row.provider_media_id ? String(row.provider_media_id) : null,
    filename: String(row.filename),
    declaredMime: row.declared_mime ? String(row.declared_mime) : null,
    detectedMime: row.detected_mime ? String(row.detected_mime) : null,
    sizeBytes: Number(row.size_bytes),
    sha256: String(row.sha256),
    storageRelPath: String(row.storage_rel_path),
    scanStatus: row.scan_status as MediaScanStatus,
    scanDetail: row.scan_detail ? String(row.scan_detail) : null,
    quarantineReason: row.quarantine_reason ? String(row.quarantine_reason) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at)
  };
}
