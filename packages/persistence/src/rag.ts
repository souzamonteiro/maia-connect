import { randomUUID } from 'node:crypto';
import {
  NotFoundError,
  ValidationError,
  type RagEvidenceItem,
  type StoredMessageEvidence,
  type TenantRagConfig
} from '@maia/domain';
import type { SqliteDatabase } from './database.js';

export class RagRepository {
  constructor(private readonly sqlite: SqliteDatabase) {}

  getConfig(tenantId: string): TenantRagConfig {
    const row = this.sqlite.db
      .prepare(`SELECT * FROM tenant_rag_configs WHERE tenant_id = ?`)
      .get(tenantId) as Record<string, unknown> | undefined;

    if (!row) {
      return {
        tenantId,
        enabled: false,
        collectionId: null,
        collectionName: null,
        topK: 5,
        minScore: 0.25,
        updatedAt: new Date(0).toISOString()
      };
    }

    return {
      tenantId: String(row.tenant_id),
      enabled: Boolean(row.enabled),
      collectionId: row.collection_id === null ? null : String(row.collection_id),
      collectionName: row.collection_name === null ? null : String(row.collection_name),
      topK: Number(row.top_k),
      minScore: Number(row.min_score),
      updatedAt: String(row.updated_at)
    };
  }

  upsertConfig(params: {
    tenantId: string;
    enabled: boolean;
    collectionId: string | null;
    collectionName?: string | null;
    topK?: number;
    minScore?: number;
  }): TenantRagConfig {
    const topK = params.topK ?? 5;
    const minScore = params.minScore ?? 0.25;
    if (!Number.isInteger(topK) || topK < 1 || topK > 20) {
      throw new ValidationError('top_k must be an integer between 1 and 20');
    }
    if (!Number.isFinite(minScore) || minScore < 0 || minScore > 1) {
      throw new ValidationError('min_score must be between 0.0 and 1.0');
    }
    const collectionId = params.collectionId?.trim() || null;
    if (params.enabled && !collectionId) {
      throw new ValidationError('collection_id is required when RAG is enabled (tenant ACL fail-closed)');
    }
    const collectionName = params.collectionName?.trim() || null;
    const updatedAt = new Date().toISOString();

    this.sqlite.db
      .prepare(
        `INSERT INTO tenant_rag_configs (tenant_id, enabled, collection_id, collection_name, top_k, min_score, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(tenant_id) DO UPDATE SET
           enabled = excluded.enabled,
           collection_id = excluded.collection_id,
           collection_name = excluded.collection_name,
           top_k = excluded.top_k,
           min_score = excluded.min_score,
           updated_at = excluded.updated_at`
      )
      .run(params.tenantId, params.enabled ? 1 : 0, collectionId, collectionName, topK, minScore, updatedAt);

    return {
      tenantId: params.tenantId,
      enabled: params.enabled,
      collectionId,
      collectionName,
      topK,
      minScore,
      updatedAt
    };
  }

  recordMessageEvidence(params: {
    tenantId: string;
    conversationId: string;
    messageId: string;
    items: RagEvidenceItem[];
  }): void {
    if (params.items.length === 0) return;
    const now = new Date().toISOString();
    this.sqlite.withImmediateTransaction((db) => {
      const stmt = db.prepare(
        `INSERT INTO message_evidence (
          id, tenant_id, conversation_id, message_id, evidence_id, document_id,
          filename, score, snippet, start_line, end_line, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const item of params.items) {
        stmt.run(
          randomUUID(),
          params.tenantId,
          params.conversationId,
          params.messageId,
          item.evidenceId,
          item.documentId,
          item.filename,
          item.score,
          item.snippet.slice(0, 1000),
          item.startLine,
          item.endLine,
          now
        );
      }
    });
  }

  listConversationEvidence(tenantId: string, conversationId: string, limit = 30): StoredMessageEvidence[] {
    const exists = this.sqlite.db
      .prepare(`SELECT 1 FROM conversations WHERE tenant_id = ? AND id = ?`)
      .get(tenantId, conversationId);
    if (!exists) {
      throw new NotFoundError('Conversation not found', 'CONVERSATION_NOT_FOUND');
    }

    const rows = this.sqlite.db
      .prepare(
        `SELECT * FROM message_evidence
         WHERE tenant_id = ? AND conversation_id = ?
         ORDER BY created_at DESC, id DESC
         LIMIT ?`
      )
      .all(tenantId, conversationId, Math.min(Math.max(limit, 1), 100)) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: String(r.id),
      tenantId: String(r.tenant_id),
      conversationId: String(r.conversation_id),
      messageId: String(r.message_id),
      evidenceId: String(r.evidence_id),
      documentId: r.document_id === null ? null : String(r.document_id),
      filename: String(r.filename),
      score: Number(r.score),
      snippet: String(r.snippet),
      startLine: r.start_line === null ? null : Number(r.start_line),
      endLine: r.end_line === null ? null : Number(r.end_line),
      createdAt: String(r.created_at)
    }));
  }
}
