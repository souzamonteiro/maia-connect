import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { MetaWhatsAppConfig } from './config.js';

export type EmulatorFaultMode =
  | 'normal'
  | 'rate_limit_429'
  | 'timeout_unknown'
  | 'fail_delivery'
  | 'out_of_order_status';

export interface EmulatorMessageRecord {
  id: string;
  wabaId: string;
  phoneNumberId: string;
  customerPhone: string;
  direction: 'customer_to_business' | 'business_to_customer';
  type: 'text' | 'template';
  body: string;
  templateName?: string;
  templateLanguage?: string;
  status: 'received' | 'sent' | 'delivered' | 'read' | 'failed';
  createdAt: string;
}

export interface EmulatorGraphRequest {
  version: string;
  phoneNumberId: string;
  authorization: string | undefined;
  body: unknown;
}

export interface EmulatorGraphResponse {
  statusCode: number;
  headers?: Record<string, string>;
  body: Record<string, unknown>;
  scheduledWebhooks?: Array<{ rawBody: string; signature: string }>;
}

const MAX_RECORDS = 500;

function sha256Buffer(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

export function signMetaWebhookPayload(appSecret: string, rawBody: string): string {
  return `sha256=${createHmac('sha256', appSecret).update(rawBody, 'utf8').digest('hex')}`;
}

/**
 * Local Meta WhatsApp Cloud API emulator for development and client demonstrations.
 * Produces authentic signed X-Hub-Signature-256 webhook envelopes and handles
 * Graph API POST /{version}/{phone_number_id}/messages requests with identical JSON contracts.
 */
export class MetaCloudApiEmulator {
  private readonly accessTokenDigest: Buffer;
  private readonly records: EmulatorMessageRecord[] = [];
  private readonly routeWabaByPhone = new Map<string, string>();
  private faultMode: EmulatorFaultMode = 'normal';
  private retryAfterSeconds = 1;
  private oneShotFault = false;
  private autoDeliverStatuses = true;

  constructor(private readonly config: MetaWhatsAppConfig) {
    this.accessTokenDigest = sha256Buffer(config.accessToken);
  }

  registerRoute(phoneNumberId: string, wabaId: string): void {
    this.routeWabaByPhone.set(phoneNumberId, wabaId);
  }

  setFault(options: {
    mode: EmulatorFaultMode;
    retryAfterSeconds?: number;
    oneShot?: boolean;
    autoDeliverStatuses?: boolean;
  }): void {
    this.faultMode = options.mode;
    if (options.retryAfterSeconds !== undefined) {
      this.retryAfterSeconds = Math.max(1, Math.min(60, Math.floor(options.retryAfterSeconds)));
    }
    if (options.oneShot !== undefined) {
      this.oneShotFault = options.oneShot;
    }
    if (options.autoDeliverStatuses !== undefined) {
      this.autoDeliverStatuses = options.autoDeliverStatuses;
    }
  }

  getFaultState(): {
    mode: EmulatorFaultMode;
    retryAfterSeconds: number;
    oneShot: boolean;
    autoDeliverStatuses: boolean;
  } {
    return {
      mode: this.faultMode,
      retryAfterSeconds: this.retryAfterSeconds,
      oneShot: this.oneShotFault,
      autoDeliverStatuses: this.autoDeliverStatuses
    };
  }

  listMessages(customerPhone?: string): EmulatorMessageRecord[] {
    if (!customerPhone) return [...this.records];
    const normalized = customerPhone.replace(/^\+/, '');
    return this.records.filter((r) => r.customerPhone === normalized);
  }

  private pushRecord(record: EmulatorMessageRecord): void {
    this.records.push(record);
    if (this.records.length > MAX_RECORDS) {
      this.records.splice(0, this.records.length - MAX_RECORDS);
    }
  }

  buildSignedInboundText(params: {
    wabaId: string;
    phoneNumberId: string;
    from: string;
    body: string;
    contactName?: string;
    timestampSeconds?: number;
    messageId?: string;
  }): { rawBody: string; signature: string; messageId: string } {
    const digitsFrom = params.from.replace(/^\+/, '');
    const messageId = params.messageId ?? `wamid.sim.${randomUUID().replaceAll('-', '')}`;
    const timestamp = String(params.timestampSeconds ?? Math.floor(Date.now() / 1000));
    this.registerRoute(params.phoneNumberId, params.wabaId);

    const envelope = {
      object: 'whatsapp_business_account',
      entry: [
        {
          id: params.wabaId,
          changes: [
            {
              field: 'messages',
              value: {
                messaging_product: 'whatsapp',
                metadata: {
                  display_phone_number: params.phoneNumberId,
                  phone_number_id: params.phoneNumberId
                },
                ...(params.contactName
                  ? {
                      contacts: [
                        {
                          profile: { name: params.contactName },
                          wa_id: digitsFrom
                        }
                      ]
                    }
                  : {}),
                messages: [
                  {
                    from: digitsFrom,
                    id: messageId,
                    timestamp,
                    type: 'text',
                    text: { body: params.body }
                  }
                ]
              }
            }
          ]
        }
      ]
    };

    const rawBody = JSON.stringify(envelope);
    const signature = signMetaWebhookPayload(this.config.appSecret, rawBody);

    this.pushRecord({
      id: messageId,
      wabaId: params.wabaId,
      phoneNumberId: params.phoneNumberId,
      customerPhone: digitsFrom,
      direction: 'customer_to_business',
      type: 'text',
      body: params.body,
      status: 'received',
      createdAt: new Date(Number(timestamp) * 1000).toISOString()
    });

    return { rawBody, signature, messageId };
  }

  buildSignedStatus(params: {
    wabaId: string;
    phoneNumberId: string;
    messageId: string;
    recipientId: string;
    status: 'sent' | 'delivered' | 'read' | 'failed';
    timestampSeconds?: number;
    errorCode?: number;
    errorTitle?: string;
  }): { rawBody: string; signature: string } {
    const timestamp = String(params.timestampSeconds ?? Math.floor(Date.now() / 1000));
    const statusObj: Record<string, unknown> = {
      id: params.messageId,
      status: params.status,
      timestamp,
      recipient_id: params.recipientId.replace(/^\+/, '')
    };
    if (params.status === 'failed') {
      statusObj.errors = [
        {
          code: params.errorCode ?? 131026,
          title: params.errorTitle ?? 'Message undeliverable (simulated)'
        }
      ];
    }

    const envelope = {
      object: 'whatsapp_business_account',
      entry: [
        {
          id: params.wabaId,
          changes: [
            {
              field: 'messages',
              value: {
                messaging_product: 'whatsapp',
                metadata: {
                  display_phone_number: params.phoneNumberId,
                  phone_number_id: params.phoneNumberId
                },
                statuses: [statusObj]
              }
            }
          ]
        }
      ]
    };

    const rawBody = JSON.stringify(envelope);
    const signature = signMetaWebhookPayload(this.config.appSecret, rawBody);

    const existing = this.records.find((r) => r.id === params.messageId);
    if (existing) {
      const rank = { received: -1, sent: 1, delivered: 2, read: 3, failed: 0 };
      if (params.status === 'failed' || rank[params.status] > rank[existing.status]) {
        existing.status = params.status;
      }
    }

    return { rawBody, signature };
  }

  handleGraphSend(req: EmulatorGraphRequest): EmulatorGraphResponse {
    const expectedPrefix = 'Bearer ';
    if (!req.authorization?.startsWith(expectedPrefix)) {
      return {
        statusCode: 401,
        body: { error: { message: 'Missing Bearer access token', type: 'OAuthException', code: 190 } }
      };
    }
    const providedToken = req.authorization.slice(expectedPrefix.length);
    if (!timingSafeEqual(this.accessTokenDigest, sha256Buffer(providedToken))) {
      return {
        statusCode: 401,
        body: { error: { message: 'Invalid access token', type: 'OAuthException', code: 190 } }
      };
    }

    const activeFault = this.faultMode;
    if (this.oneShotFault && activeFault !== 'normal') {
      this.faultMode = 'normal';
    }

    if (activeFault === 'rate_limit_429') {
      return {
        statusCode: 429,
        headers: { 'retry-after': String(this.retryAfterSeconds) },
        body: { error: { message: 'Rate limit hit (simulated)', type: 'OAuthException', code: 80007 } }
      };
    }

    if (activeFault === 'timeout_unknown') {
      return {
        statusCode: 504,
        body: { error: { message: 'Gateway timeout (simulated)', code: 504 } }
      };
    }

    const payload = req.body as Record<string, unknown> | null;
    if (
      !payload ||
      payload.messaging_product !== 'whatsapp' ||
      typeof payload.to !== 'string' ||
      !/^\d{7,15}$/.test(payload.to)
    ) {
      return {
        statusCode: 400,
        body: { error: { message: 'Invalid WhatsApp Cloud API request', code: 100 } }
      };
    }

    let type: 'text' | 'template';
    let bodyText: string;
    let templateName: string | undefined;
    let templateLanguage: string | undefined;

    if (payload.type === 'text') {
      const textObj = payload.text as { body?: unknown } | undefined;
      if (typeof textObj?.body !== 'string' || textObj.body.length === 0) {
        return {
          statusCode: 400,
          body: { error: { message: 'Missing text.body', code: 100 } }
        };
      }
      type = 'text';
      bodyText = textObj.body;
    } else if (payload.type === 'template') {
      const tpl = payload.template as { name?: unknown; language?: { code?: unknown } } | undefined;
      if (typeof tpl?.name !== 'string' || tpl.name.length === 0) {
        return {
          statusCode: 400,
          body: { error: { message: 'Missing template.name', code: 100 } }
        };
      }
      type = 'template';
      templateName = tpl.name;
      templateLanguage = typeof tpl.language?.code === 'string' ? tpl.language.code : 'pt_BR';
      bodyText = `[Template: ${templateName} (${templateLanguage})]`;
    } else {
      return {
        statusCode: 400,
        body: { error: { message: 'Unsupported message type in emulator', code: 100 } }
      };
    }

    const wamid = `wamid.sim.${randomUUID().replaceAll('-', '')}`;
    const wabaId = this.routeWabaByPhone.get(req.phoneNumberId) ?? '100000000000001';
    const nowSec = Math.floor(Date.now() / 1000);

    this.pushRecord({
      id: wamid,
      wabaId,
      phoneNumberId: req.phoneNumberId,
      customerPhone: payload.to,
      direction: 'business_to_customer',
      type,
      body: bodyText,
      ...(templateName ? { templateName } : {}),
      ...(templateLanguage ? { templateLanguage } : {}),
      status: 'sent',
      createdAt: new Date(nowSec * 1000).toISOString()
    });

    const scheduledWebhooks: Array<{ rawBody: string; signature: string }> = [];
    if (this.autoDeliverStatuses) {
      if (activeFault === 'fail_delivery') {
        scheduledWebhooks.push(
          this.buildSignedStatus({
            wabaId,
            phoneNumberId: req.phoneNumberId,
            messageId: wamid,
            recipientId: payload.to,
            status: 'failed',
            timestampSeconds: nowSec
          })
        );
      } else if (activeFault === 'out_of_order_status') {
        scheduledWebhooks.push(
          this.buildSignedStatus({
            wabaId,
            phoneNumberId: req.phoneNumberId,
            messageId: wamid,
            recipientId: payload.to,
            status: 'read',
            timestampSeconds: nowSec + 2
          }),
          this.buildSignedStatus({
            wabaId,
            phoneNumberId: req.phoneNumberId,
            messageId: wamid,
            recipientId: payload.to,
            status: 'sent',
            timestampSeconds: nowSec
          })
        );
      } else {
        scheduledWebhooks.push(
          this.buildSignedStatus({
            wabaId,
            phoneNumberId: req.phoneNumberId,
            messageId: wamid,
            recipientId: payload.to,
            status: 'sent',
            timestampSeconds: nowSec
          }),
          this.buildSignedStatus({
            wabaId,
            phoneNumberId: req.phoneNumberId,
            messageId: wamid,
            recipientId: payload.to,
            status: 'delivered',
            timestampSeconds: nowSec + 1
          })
        );
      }
    }

    return {
      statusCode: 200,
      body: {
        messaging_product: 'whatsapp',
        contacts: [{ input: payload.to, wa_id: payload.to }],
        messages: [{ id: wamid, message_status: 'accepted' }]
      },
      scheduledWebhooks
    };
  }
}
