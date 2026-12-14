import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ForbiddenError, ValidationError } from '@maia/domain';
import { TwilioRepository, type SqliteDatabase } from '@maia/persistence';
import {
  inboundPath, messageSidPattern, statusPath, twilioConfig, validateTwilioRequest, whatsappAddressPattern
} from '@maia/twilio';

export function registerTwilioWebhook(
  app: FastifyInstance, sqlite: SqliteDatabase, config: ReturnType<typeof twilioConfig>
): void {
  const repository = new TwilioRepository(sqlite);
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_request, body, done) => {
    done(null, body);
  });

  function signedForm(request: FastifyRequest): Record<string, string> {
    if (typeof request.body !== 'string' || !request.url.startsWith('/')) {
      throw new ValidationError('Invalid Twilio webhook form', 'INVALID_TWILIO_FORM');
    }
    const entries = [...new URLSearchParams(request.body)];
    if (new Set(entries.map(([key]) => key)).size !== entries.length) {
      throw new ValidationError('Repeated Twilio webhook fields', 'INVALID_TWILIO_FORM');
    }
    const form = Object.fromEntries(entries);
    const signature = request.headers['x-twilio-signature'];
    if (typeof signature !== 'string' || !validateTwilioRequest(config, signature, request.url, form) ||
        form.AccountSid !== config.accountSid) {
      throw new ForbiddenError('Twilio signature or account verification failed', 'INVALID_TWILIO_SIGNATURE');
    }
    return form;
  }

  app.post(inboundPath, { bodyLimit: 64 * 1024 }, async (request, reply) => {
    const form = signedForm(request);
    const { MessageSid: sid, From: from, To: to, Body: body, NumMedia: media } = form;
    if (!sid || !messageSidPattern.test(sid) || !from || !whatsappAddressPattern.test(from) ||
        to !== `whatsapp:${config.sender}`) {
      throw new ForbiddenError('Twilio Sandbox route verification failed', 'INVALID_TWILIO_ROUTE');
    }
    const unsupported = media !== '0' || !body?.trim();
    const result = repository.receive(config.accountSid, config.sender, sid, from.slice(9), body ?? '', unsupported);
    if (unsupported && !result.duplicated) request.log.warn('Unsupported Twilio Sandbox message quarantined');
    return reply.type('application/xml').send('<Response/>');
  });

  app.post(statusPath, { bodyLimit: 64 * 1024 }, async (request, reply) => {
    const { MessageSid: sid, MessageStatus: status, EventType: event, From: from, To: to } = signedForm(request);
    const { outbox_id: outboxId } = request.query as Record<string, unknown>;
    if (typeof outboxId !== 'string' || !/^[a-f0-9-]{36}$/.test(outboxId) || !sid ||
        !messageSidPattern.test(sid) || !status || from !== `whatsapp:${config.sender}` ||
        !to || !whatsappAddressPattern.test(to)) {
      throw new ValidationError('Invalid Twilio status callback', 'INVALID_TWILIO_STATUS');
    }
    repository.delivery(config.accountSid, config.sender, to.slice(9), outboxId, sid, event === 'READ' ? 'read' : status);
    return reply.code(204).send();
  });
}
