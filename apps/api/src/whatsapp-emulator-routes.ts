import type { FastifyInstance, FastifyRequest } from 'fastify';
import { NotFoundError, ValidationError, type PermissionAction } from '@maia/domain';
import type { AuthContext } from '@maia/identity';
import { ConversationRepository, type SqliteDatabase } from '@maia/persistence';
import {
  MetaCloudApiEmulator,
  type EmulatorFaultMode,
  type MetaWhatsAppConfig
} from '@maia/whatsapp';

export interface RegisterWhatsAppEmulatorOptions {
  sqlite: SqliteDatabase;
  config: MetaWhatsAppConfig;
  requireAuth: (request: FastifyRequest, action?: PermissionAction) => AuthContext;
  emulator?: MetaCloudApiEmulator;
}

const VALID_FAULTS: readonly EmulatorFaultMode[] = [
  'normal',
  'rate_limit_429',
  'timeout_unknown',
  'fail_delivery',
  'out_of_order_status'
];

export function registerWhatsAppEmulatorRoutes(
  app: FastifyInstance,
  options: RegisterWhatsAppEmulatorOptions
): MetaCloudApiEmulator {
  const emulator = options.emulator ?? new MetaCloudApiEmulator(options.config);
  const convRepo = new ConversationRepository(options.sqlite);

  function findTenantWhatsAppChannel(tenantId: string, requestedPhoneNumberId?: string) {
    const row = requestedPhoneNumberId
      ? (options.sqlite.db
          .prepare(
            `SELECT id, external_account, external_number
             FROM channels
             WHERE tenant_id = ? AND provider = 'whatsapp' AND transport IS NULL
               AND active = 1 AND external_number = ?
             LIMIT 1`
          )
          .get(tenantId, requestedPhoneNumberId) as
          | { id: string; external_account: string; external_number: string }
          | undefined)
      : (options.sqlite.db
          .prepare(
            `SELECT id, external_account, external_number
             FROM channels
             WHERE tenant_id = ? AND provider = 'whatsapp' AND transport IS NULL AND active = 1
             ORDER BY created_at ASC LIMIT 1`
          )
          .get(tenantId) as
          | { id: string; external_account: string; external_number: string }
          | undefined);
    if (!row) {
      throw new NotFoundError('Active WhatsApp Cloud API channel not found for tenant', 'CHANNEL_NOT_FOUND');
    }
    return row;
  }

  async function deliverSignedWebhook(rawBody: string, signature: string) {
    return app.inject({
      method: 'POST',
      url: '/webhooks/whatsapp',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': signature
      },
      payload: rawBody
    });
  }

  // Simulated Meta Graph API endpoint consumed by the real MetaWhatsAppAdapter.
  app.post('/_emulator/graph/:version/:phoneNumberId/messages', async (request, reply) => {
    const params = request.params as { version: string; phoneNumberId: string };
    const channelRow = options.sqlite.db
      .prepare(
        `SELECT external_account FROM channels
         WHERE provider = 'whatsapp' AND transport IS NULL AND external_number = ? AND active = 1
         LIMIT 1`
      )
      .get(params.phoneNumberId) as { external_account: string } | undefined;
    if (channelRow) {
      emulator.registerRoute(params.phoneNumberId, channelRow.external_account);
    }

    const res = emulator.handleGraphSend({
      version: params.version,
      phoneNumberId: params.phoneNumberId,
      authorization: request.headers.authorization,
      body: request.body
    });

    if (res.headers) {
      for (const [k, v] of Object.entries(res.headers)) {
        reply.header(k, v);
      }
    }

    if (res.scheduledWebhooks && res.scheduledWebhooks.length > 0) {
      const webhooks = res.scheduledWebhooks;
      // Delay slightly so MetaWhatsAppAdapter commits provider_message_id before status callbacks arrive.
      setTimeout(() => {
        void (async () => {
          for (const wh of webhooks) {
            await deliverSignedWebhook(wh.rawBody, wh.signature).catch(() => undefined);
          }
        })();
      }, 25);
    }

    return reply.status(res.statusCode).send(res.body);
  });

  app.post('/v1/whatsapp-emulator/inbound', async (request, reply) => {
    const ctx = options.requireAuth(request, 'simulator:use');
    const body = request.body as {
      phone_number_id?: string;
      from?: string;
      contact_name?: string;
      body?: string;
      timestamp_seconds?: number;
    } | null;

    if (typeof body?.from !== 'string' || !/^\+?[1-9]\d{6,14}$/.test(body.from.trim())) {
      throw new ValidationError('from must be a valid E.164 phone number');
    }
    if (typeof body?.body !== 'string' || body.body.trim().length === 0) {
      throw new ValidationError('body is required');
    }
    if (
      body.timestamp_seconds !== undefined &&
      (!Number.isInteger(body.timestamp_seconds) || body.timestamp_seconds <= 0)
    ) {
      throw new ValidationError('timestamp_seconds must be a positive integer');
    }

    const channel = findTenantWhatsAppChannel(ctx.tenantId, body.phone_number_id?.trim());
    const signed = emulator.buildSignedInboundText({
      wabaId: channel.external_account,
      phoneNumberId: channel.external_number,
      from: body.from.trim(),
      ...(typeof body.contact_name === 'string' && body.contact_name.trim()
        ? { contactName: body.contact_name.trim() }
        : {}),
      body: body.body.trim(),
      ...(body.timestamp_seconds !== undefined ? { timestampSeconds: body.timestamp_seconds } : {})
    });

    const webhookRes = await deliverSignedWebhook(signed.rawBody, signed.signature);
    return reply.status(webhookRes.statusCode === 200 ? 202 : webhookRes.statusCode).send({
      accepted: webhookRes.statusCode === 200,
      messageId: signed.messageId,
      wabaId: channel.external_account,
      phoneNumberId: channel.external_number
    });
  });

  app.post('/v1/whatsapp-emulator/conversations/:id/inbound', async (request, reply) => {
    const ctx = options.requireAuth(request, 'simulator:use');
    const params = request.params as { id: string };
    const body = request.body as { body?: string; timestamp_seconds?: number } | null;
    if (typeof body?.body !== 'string' || body.body.trim().length === 0) {
      throw new ValidationError('body is required');
    }

    const conv = convRepo.getById(ctx.tenantId, params.id);
    const channelRow = options.sqlite.db
      .prepare(
        `SELECT external_account, external_number FROM channels
         WHERE tenant_id = ? AND id = ? AND provider = 'whatsapp' AND transport IS NULL AND active = 1`
      )
      .get(ctx.tenantId, conv.channelId) as
      | { external_account: string; external_number: string }
      | undefined;
    const identityRow = options.sqlite.db
      .prepare(
        `SELECT value FROM contact_identities
         WHERE tenant_id = ? AND contact_id = ? AND provider = 'whatsapp' AND type = 'phone_e164'
         LIMIT 1`
      )
      .get(ctx.tenantId, conv.contactId) as { value: string } | undefined;

    if (!channelRow || !identityRow) {
      throw new NotFoundError('WhatsApp Cloud API channel or contact phone not found', 'NOT_FOUND');
    }

    const signed = emulator.buildSignedInboundText({
      wabaId: channelRow.external_account,
      phoneNumberId: channelRow.external_number,
      from: identityRow.value,
      body: body.body.trim(),
      ...(body.timestamp_seconds !== undefined ? { timestampSeconds: body.timestamp_seconds } : {})
    });

    const webhookRes = await deliverSignedWebhook(signed.rawBody, signed.signature);
    return reply.status(webhookRes.statusCode === 200 ? 202 : webhookRes.statusCode).send({
      accepted: webhookRes.statusCode === 200,
      messageId: signed.messageId
    });
  });

  app.post('/v1/whatsapp-emulator/status', async (request, reply) => {
    const ctx = options.requireAuth(request, 'simulator:use');
    const body = request.body as {
      phone_number_id?: string;
      message_id?: string;
      recipient_id?: string;
      status?: 'sent' | 'delivered' | 'read' | 'failed';
      timestamp_seconds?: number;
      error_code?: number;
    } | null;

    if (
      typeof body?.message_id !== 'string' ||
      !body.message_id.trim() ||
      typeof body?.recipient_id !== 'string' ||
      !body.recipient_id.trim() ||
      !body.status ||
      !['sent', 'delivered', 'read', 'failed'].includes(body.status)
    ) {
      throw new ValidationError('message_id, recipient_id, and valid status are required');
    }

    const channel = findTenantWhatsAppChannel(ctx.tenantId, body.phone_number_id?.trim());
    const signed = emulator.buildSignedStatus({
      wabaId: channel.external_account,
      phoneNumberId: channel.external_number,
      messageId: body.message_id.trim(),
      recipientId: body.recipient_id.trim(),
      status: body.status,
      ...(body.timestamp_seconds !== undefined ? { timestampSeconds: body.timestamp_seconds } : {}),
      ...(body.error_code !== undefined ? { errorCode: body.error_code } : {})
    });

    const webhookRes = await deliverSignedWebhook(signed.rawBody, signed.signature);
    return reply.status(webhookRes.statusCode === 200 ? 202 : webhookRes.statusCode).send({
      accepted: webhookRes.statusCode === 200
    });
  });

  app.get('/v1/whatsapp-emulator/messages', async (request) => {
    const ctx = options.requireAuth(request, 'simulator:use');
    const query = request.query as { phone?: string };
    const tenantNumbers = new Set(
      (
        options.sqlite.db
          .prepare(
            `SELECT external_number FROM channels
             WHERE tenant_id = ? AND provider = 'whatsapp' AND transport IS NULL`
          )
          .all(ctx.tenantId) as Array<{ external_number: string }>
      ).map((r) => r.external_number)
    );
    const items = emulator
      .listMessages(query.phone)
      .filter((record) => tenantNumbers.has(record.phoneNumberId));
    return { items };
  });

  app.get('/v1/whatsapp-emulator/fault', async (request) => {
    options.requireAuth(request, 'simulator:use');
    return emulator.getFaultState();
  });

  app.post('/v1/whatsapp-emulator/fault', async (request) => {
    options.requireAuth(request, 'simulator:use');
    const body = request.body as {
      mode?: EmulatorFaultMode;
      retry_after_seconds?: number;
      one_shot?: boolean;
      auto_deliver_statuses?: boolean;
    } | null;

    if (!body?.mode || !VALID_FAULTS.includes(body.mode)) {
      throw new ValidationError(`mode must be one of: ${VALID_FAULTS.join(', ')}`);
    }
    emulator.setFault({
      mode: body.mode,
      ...(body.retry_after_seconds !== undefined ? { retryAfterSeconds: body.retry_after_seconds } : {}),
      ...(body.one_shot !== undefined ? { oneShot: body.one_shot } : {}),
      ...(body.auto_deliver_statuses !== undefined
        ? { autoDeliverStatuses: body.auto_deliver_statuses }
        : {})
    });
    return emulator.getFaultState();
  });

  app.post('/v1/whatsapp-emulator/conversations/:id/expire-window', async (request) => {
    const ctx = options.requireAuth(request, 'simulator:use');
    const params = request.params as { id: string };
    convRepo.getById(ctx.tenantId, params.id);
    const expiredAt = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
    options.sqlite.db
      .prepare(`UPDATE conversations SET last_customer_at = ?, updated_at = ? WHERE tenant_id = ? AND id = ?`)
      .run(expiredAt, new Date().toISOString(), ctx.tenantId, params.id);
    return { conversationId: params.id, lastCustomerAt: expiredAt };
  });

  return emulator;
}
