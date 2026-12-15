import type { RagEvidenceItem } from '@maia/domain';

export interface MaiaRagConfig {
  baseUrl: string;
  timeoutMs?: number;
}

export interface MaiaRagCollection {
  id: string;
  name: string;
  description: string;
  documentCount: number;
  createdAt: string | null;
}

export interface MaiaRagDocument {
  id: string;
  filename: string;
  status: string;
  chunkCount: number;
  createdAt: string | null;
}

export interface MaiaRagHealth {
  ok: boolean;
  service: string;
  version: string;
  vectorsCount?: number;
}

const MAX_SNIPPET_LENGTH = 800;

function sanitizeSnippet(raw: string): string {
  // Strip ASCII control characters except newline/tab and cap snippet size.
  return raw
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .trim()
    .slice(0, MAX_SNIPPET_LENGTH);
}

/**
 * Private HTTP client for Maia RAG (default http://127.0.0.1:4310).
 * Enforces fail-closed per-tenant collection ACL on every retrieval and document operation.
 */
export class MaiaRagClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly http: typeof fetch;

  constructor(config: MaiaRagConfig, http: typeof fetch = fetch) {
    const parsed = new URL(config.baseUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('MAIA_RAG_BASE_URL must use http or https');
    }
    this.baseUrl = config.baseUrl.replace(/\/+$/, '');
    this.timeoutMs = config.timeoutMs ?? 10_000;
    this.http = http;
  }

  async health(): Promise<MaiaRagHealth> {
    try {
      const res = await this.http(`${this.baseUrl}/api/health`, {
        method: 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(Math.min(this.timeoutMs, 5000))
      });
      if (!res.ok) {
        return { ok: false, service: 'maia-rag', version: 'unknown' };
      }
      const data = (await res.json()) as {
        ok?: boolean;
        service?: string;
        version?: string;
        components?: { qdrant?: { vectorsCount?: number } };
      };
      return {
        ok: Boolean(data.ok),
        service: data.service ?? 'maia-rag',
        version: data.version ?? 'unknown',
        ...(data.components?.qdrant?.vectorsCount !== undefined
          ? { vectorsCount: data.components.qdrant.vectorsCount }
          : {})
      };
    } catch {
      return { ok: false, service: 'maia-rag', version: 'unreachable' };
    }
  }

  async listCollections(): Promise<MaiaRagCollection[]> {
    const res = await this.http(`${this.baseUrl}/api/collections`, {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(this.timeoutMs)
    });
    if (!res.ok) {
      throw new Error(`Maia RAG collections request failed (${res.status})`);
    }
    const rows = (await res.json()) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      description: String(r.description ?? ''),
      documentCount: Number(r.document_count ?? r.documentCount ?? 0),
      createdAt: r.created_at ? String(r.created_at) : null
    }));
  }

  async createCollection(name: string, description = ''): Promise<MaiaRagCollection> {
    const res = await this.http(`${this.baseUrl}/api/collections`, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(this.timeoutMs),
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: name.trim(), description: description.trim() })
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(err.error ?? `Failed to create collection (${res.status})`);
    }
    const r = (await res.json()) as Record<string, unknown>;
    return {
      id: String(r.id),
      name: String(r.name),
      description: String(r.description ?? ''),
      documentCount: 0,
      createdAt: r.created_at ? String(r.created_at) : null
    };
  }

  async listDocuments(collectionId: string, limit = 100): Promise<MaiaRagDocument[]> {
    if (!collectionId || !collectionId.trim()) {
      // Fail-closed: never list documents without a tenant-scoped collectionId
      return [];
    }
    const qs = new URLSearchParams({
      collectionId: collectionId.trim(),
      limit: String(Math.min(Math.max(limit, 1), 200))
    });
    const res = await this.http(`${this.baseUrl}/api/documents?${qs.toString()}`, {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(this.timeoutMs)
    });
    if (!res.ok) {
      throw new Error(`Maia RAG list documents failed (${res.status})`);
    }
    const data = (await res.json()) as { documents?: Array<Record<string, unknown>> };
    return (data.documents ?? []).map((d) => ({
      id: String(d.id),
      filename: String(d.filename ?? d.original_name ?? d.id),
      status: String(d.status ?? 'unknown'),
      chunkCount: Number(d.chunk_count ?? d.chunkCount ?? 0),
      createdAt: d.created_at ? String(d.created_at) : null
    }));
  }

  /**
   * Semantic search strictly scoped to a single tenant-owned collectionId.
   * Fails closed (returns []) if collectionId is missing or if Maia RAG is unreachable.
   * Defense-in-depth post-filters every result against collectionId.
   */
  async search(params: {
    query: string;
    collectionId: string | null | undefined;
    topK?: number;
    minScore?: number;
  }): Promise<RagEvidenceItem[]> {
    const query = params.query.trim();
    const collectionId = params.collectionId?.trim();
    if (!query || !collectionId) {
      return [];
    }

    try {
      const res = await this.http(`${this.baseUrl}/api/search`, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(this.timeoutMs),
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          query,
          options: {
            collectionId,
            topK: params.topK ?? 5,
            minScore: params.minScore ?? 0.25
          }
        })
      });
      if (!res.ok) return [];

      const data = (await res.json()) as {
        results?: Array<Record<string, unknown>>;
      };
      const items: RagEvidenceItem[] = [];

      for (const r of data.results ?? []) {
        // Defense-in-depth tenant ACL check: reject any chunk belonging to another collection
        if (typeof r.collectionId === 'string' && r.collectionId !== collectionId) {
          continue;
        }
        const rawText = typeof r.text === 'string' ? r.text : '';
        const snippet = sanitizeSnippet(rawText);
        if (!snippet) continue;

        const evidenceId = String(r.id ?? `${r.documentId ?? 'doc'}:${r.chunkIndex ?? items.length}`);
        items.push({
          evidenceId,
          documentId: r.documentId ? String(r.documentId) : null,
          filename: String(r.filename ?? 'document'),
          score: Number(r.score ?? 0),
          snippet,
          startLine: typeof r.startLine === 'number' ? r.startLine : null,
          endLine: typeof r.endLine === 'number' ? r.endLine : null,
          collectionId
        });
      }

      return items;
    } catch {
      return [];
    }
  }

  /**
   * Uploads a text/Markdown/document directly into the tenant's authorized Maia RAG collection.
   * Fail-closed if collectionId is absent.
   */
  async uploadDocument(params: {
    collectionId: string;
    filename: string;
    content: string | Uint8Array;
    mimeType?: string;
    aiClassification?: boolean;
  }): Promise<{ id: string; filename: string; status: string }> {
    const collectionId = params.collectionId.trim();
    if (!collectionId) {
      throw new Error('collectionId is required to upload a document');
    }
    const safeName = params.filename.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 128) || 'document.txt';
    const form = new FormData();
    const bytes =
      typeof params.content === 'string'
        ? new TextEncoder().encode(params.content)
        : new Uint8Array(params.content);
    const blob = new Blob([bytes], { type: params.mimeType ?? 'text/plain; charset=utf-8' });
    form.append('file', blob, safeName);
    form.append('collectionId', collectionId);
    form.append('aiClassification', params.aiClassification === false ? 'false' : 'true');

    const res = await this.http(`${this.baseUrl}/api/documents`, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(Math.max(this.timeoutMs, 30_000)),
      body: form
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(err.error ?? `Failed to ingest document (${res.status})`);
    }
    const data = (await res.json()) as Record<string, unknown>;
    return {
      id: String(data.id ?? data.documentId ?? ''),
      filename: String(data.filename ?? safeName),
      status: String(data.status ?? 'indexed')
    };
  }
}
