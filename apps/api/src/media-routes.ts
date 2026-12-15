import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ValidationError, type PermissionAction, type TransportProvider } from '@maia/domain';
import type { AuthContext } from '@maia/identity';
import type { MediaPipelineService } from '@maia/media';
import { AuditRepository, ConversationRepository, type SqliteDatabase } from '@maia/persistence';

export interface MediaRoutesOptions {
  sqlite: SqliteDatabase;
  mediaService: MediaPipelineService;
  requireAuth: (request: FastifyRequest, action?: PermissionAction) => AuthContext;
  defaultProvider: TransportProvider;
}

export function registerMediaRoutes(app: FastifyInstance, options: MediaRoutesOptions): void {
  const convRepo = new ConversationRepository(options.sqlite);
  const auditRepo = new AuditRepository(options.sqlite);

  app.get('/v1/conversations/:id/media', async (request) => {
    const ctx = options.requireAuth(request, 'media:read');
    const params = request.params as { id: string };
    convRepo.getById(ctx.tenantId, params.id);
    return { items: options.mediaService.listByConversation(ctx.tenantId, params.id) };
  });

  app.post('/v1/conversations/:id/media', { bodyLimit: 16 * 1024 * 1024 }, async (request, reply) => {
    const ctx = options.requireAuth(request, 'media:upload');
    const params = request.params as { id: string };
    const body = request.body as {
      filename?: string;
      declared_mime?: string | null;
      content_base64?: string;
      message_id?: string | null;
      provider_media_id?: string | null;
    } | null;

    if (
      typeof body?.filename !== 'string' ||
      !body.filename.trim() ||
      typeof body?.content_base64 !== 'string' ||
      !body.content_base64.trim()
    ) {
      throw new ValidationError('filename and content_base64 are required');
    }

    convRepo.getById(ctx.tenantId, params.id);
    const buffer = Buffer.from(body.content_base64, 'base64');
    const attachment = await options.mediaService.ingestBuffer({
      tenantId: ctx.tenantId,
      conversationId: params.id,
      messageId: body.message_id ?? null,
      provider: options.defaultProvider,
      providerMediaId: body.provider_media_id ?? null,
      filename: body.filename,
      declaredMime: body.declared_mime ?? null,
      buffer
    });

    auditRepo.append({
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: 'media:ingest',
      resourceType: 'media_attachment',
      resourceId: attachment.id,
      result: attachment.scanStatus === 'CLEAN' ? 'success' : 'deny',
      correlationId: request.correlationId,
      metadata: {
        conversationId: params.id,
        scanStatus: attachment.scanStatus,
        detectedMime: attachment.detectedMime,
        quarantineReason: attachment.quarantineReason
      }
    });

    const statusCode = attachment.scanStatus === 'CLEAN' ? 201 : 202;
    return reply.status(statusCode).send({ item: attachment });
  });

  app.post('/v1/media/:id/signed-url', async (request) => {
    const ctx = options.requireAuth(request, 'media:read');
    const params = request.params as { id: string };
    const issued = options.mediaService.issueSignedDownloadUrl({
      tenantId: ctx.tenantId,
      attachmentId: params.id,
      userId: ctx.userId
    });
    auditRepo.append({
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: 'media:issue_signed_url',
      resourceType: 'media_attachment',
      resourceId: params.id,
      result: 'success',
      correlationId: request.correlationId,
      metadata: { expiresAt: issued.expiresAt }
    });
    return {
      url: issued.url,
      expires_at: issued.expiresAt,
      filename: issued.attachment.filename,
      mime: issued.attachment.detectedMime
    };
  });

  // Short-lived signed URL download (verifies HMAC token + expiry + CLEAN scan status)
  app.get('/v1/media/:id/download', async (request, reply) => {
    const params = request.params as { id: string };
    const q = request.query as { token?: string };
    if (typeof q.token !== 'string' || !q.token.trim()) {
      throw new ValidationError('Signed download token is required', 'MEDIA_TOKEN_MISSING');
    }

    const { attachment, buffer } = options.mediaService.verifyAndReadCleanAttachment(
      params.id,
      q.token.trim()
    );

    return reply
      .header('content-type', attachment.detectedMime ?? 'application/octet-stream')
      .header('content-disposition', `attachment; filename="${attachment.filename.replace(/"/g, '')}"`)
      .header('x-content-type-options', 'nosniff')
      .header('cache-control', 'no-store')
      .send(buffer);
  });
}
