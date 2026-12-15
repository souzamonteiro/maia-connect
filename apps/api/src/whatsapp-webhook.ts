import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { ForbiddenError, ValidationError } from '@maia/domain';
import { ChannelRepository, InboxOutboxRepository, type SqliteDatabase } from '@maia/persistence';

export interface WhatsAppWebhookCredentials {
  appSecret: string;
  verifyToken: string;
}

type JsonObject = Record<string, unknown>;

interface WebhookEvent {
  account: string;
  phoneNumberId: string | undefined;
  key: string;
  payload: JsonObject;
  quarantineCode?: string;
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function digits(value: unknown): value is string {
  return typeof value === 'string' && /^\d{1,32}$/.test(value);
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 512;
}

function digest(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

function normalizeEnvelope(envelope: unknown): WebhookEvent[] {
  if (!isObject(envelope) || envelope.object !== 'whatsapp_business_account' ||
      !Array.isArray(envelope.entry) || envelope.entry.length === 0) {
    throw new ValidationError('Invalid WhatsApp webhook envelope', 'INVALID_WEBHOOK');
  }

  const events: WebhookEvent[] = [];
  for (const entry of envelope.entry as unknown[]) {
    if (!isObject(entry) || !digits(entry.id) || !Array.isArray(entry.changes) || entry.changes.length === 0) {
      throw new ValidationError('Invalid WhatsApp webhook entry', 'INVALID_WEBHOOK');
    }
    for (const change of entry.changes as unknown[]) {
      const value = isObject(change) && isObject(change.value) ? change.value : undefined;
      const metadata = value && isObject(value.metadata) ? value.metadata : undefined;
      const route = {
        account: entry.id,
        phoneNumberId: digits(metadata?.phone_number_id) ? metadata.phone_number_id : undefined
      };
      const field = isObject(change) ? change.field : undefined;
      const unknownEvent = (item: unknown) => {
        events.push({
          ...route,
          key: `unknown:${digest(JSON.stringify([field, item]))}`,
          payload: { kind: 'unsupported' },
          quarantineCode: 'UNSUPPORTED_WHATSAPP_EVENT'
        });
      };
      if (field !== 'messages' || !value) {
        unknownEvent(change);
        continue;
      }

      const messages: unknown[] = Array.isArray(value.messages) ? value.messages : [];
      const statuses: unknown[] = Array.isArray(value.statuses) ? value.statuses : [];
      const contactNames = new Map<string, string>();
      if (Array.isArray(value.contacts)) {
        for (const c of value.contacts as unknown[]) {
          if (isObject(c) && digits(c.wa_id) && isObject(c.profile) && typeof c.profile.name === 'string') {
            const trimmed = c.profile.name.trim();
            if (trimmed.length > 0 && trimmed.length <= 128) {
              contactNames.set(c.wa_id, trimmed);
            }
          }
        }
      }
      if (!messages.length && !statuses.length) unknownEvent(change);
      for (const item of messages) {
        if (isObject(item) && identifier(item.id) && digits(item.from) && digits(item.timestamp) &&
            item.type === 'text' && isObject(item.text) && typeof item.text.body === 'string') {
          const contactName = contactNames.get(item.from);
          events.push({
            ...route,
            key: `message:${item.id}`,
            payload: {
              kind: 'text',
              id: item.id,
              from: item.from,
              timestamp: item.timestamp,
              body: item.text.body,
              ...(contactName ? { contactName } : {})
            }
          });
        } else {
          unknownEvent(item);
        }
      }
      for (const item of statuses) {
        if (isObject(item) && identifier(item.id) && digits(item.timestamp) &&
            typeof item.status === 'string' && ['sent', 'delivered', 'read', 'failed'].includes(item.status)) {
          let errorCode: string | undefined;
          if (Array.isArray(item.errors) && item.errors.length > 0 && isObject(item.errors[0])) {
            const rawCode = item.errors[0].code;
            if (typeof rawCode === 'number' || typeof rawCode === 'string') {
              errorCode = `META_${String(rawCode)}`;
            }
          }
          events.push({
            ...route,
            key: `status:${item.id}:${item.status}:${item.timestamp}`,
            payload: {
              kind: 'status',
              id: item.id,
              status: item.status,
              timestamp: item.timestamp,
              ...(errorCode ? { errorCode } : {})
            }
          });
        } else {
          unknownEvent(item);
        }
      }
    }
  }
  return events;
}

export function registerWhatsAppWebhook(
  app: FastifyInstance,
  sqlite: SqliteDatabase,
  credentials: WhatsAppWebhookCredentials
): void {
  const channels = new ChannelRepository(sqlite);
  const inbox = new InboxOutboxRepository(sqlite);
  const verifyToken = Buffer.from(digest(credentials.verifyToken), 'hex');

  app.removeAllContentTypeParsers();
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_request, body, done) => {
    done(null, body);
  });

  app.get('/webhooks/whatsapp', async (request, reply) => {
    const query = request.query as JsonObject;
    const token = query['hub.verify_token'];
    const challenge = query['hub.challenge'];
    if (query['hub.mode'] !== 'subscribe' || !digits(challenge) || typeof token !== 'string' ||
        !timingSafeEqual(verifyToken, Buffer.from(digest(token), 'hex'))) {
      throw new ForbiddenError('WhatsApp verification failed', 'WEBHOOK_VERIFICATION_FAILED');
    }
    return reply.type('text/plain').send(challenge);
  });

  app.post('/webhooks/whatsapp', { bodyLimit: 1024 * 1024 }, async (request, reply) => {
    const raw = request.body;
    const signature = request.headers['x-hub-signature-256'];
    if (!Buffer.isBuffer(raw) || typeof signature !== 'string' || !/^sha256=[a-fA-F0-9]{64}$/.test(signature) ||
        !timingSafeEqual(Buffer.from(signature.slice(7), 'hex'), createHmac('sha256', credentials.appSecret).update(raw).digest())) {
      throw new ForbiddenError('WhatsApp signature verification failed', 'INVALID_WEBHOOK_SIGNATURE');
    }

    let envelope: unknown;
    try {
      envelope = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
    } catch {
      throw new ValidationError('Invalid WhatsApp webhook JSON', 'INVALID_WEBHOOK');
    }

    const events = normalizeEnvelope(envelope);
    const quarantined = sqlite.withImmediateTransaction((db) => {
      let unrouted = 0;
      let unsupported = 0;
      for (const event of events) {
        const number = event.phoneNumberId;
        const channel = number ? channels.findActiveWhatsAppRoute(event.account, number, db) : null;
        if (!channel) {
          unrouted++;
          continue;
        }
        const receipt = inbox.enqueueInbox({
          tenantId: channel.tenantId,
          provider: 'whatsapp',
          account: channel.externalAccount,
          eventKey: `${channel.externalNumber}:${event.key}`,
          payload: { channelId: channel.id, ...event.payload },
          ...(event.quarantineCode ? { quarantineCode: event.quarantineCode } : {})
        }, db);
        if (!receipt.duplicated && event.quarantineCode) unsupported++;
      }
      const firstReceipt = inbox.recordWhatsAppReceipt(digest(raw), unrouted, db);
      return { unrouted: firstReceipt ? unrouted : 0, unsupported };
    });
    if (quarantined.unrouted || quarantined.unsupported) {
      request.log.warn(quarantined, 'WhatsApp webhook events quarantined');
    }
    return reply.type('text/plain').send('OK');
  });
}
