import type {
  ChannelOutboundTransport,
  OutboundDispatchRequest,
  OutboundDispatchResult
} from '@maia/domain';
import { WhatsAppRepository, type SqliteDatabase } from '@maia/persistence';
import type { MetaWhatsAppConfig } from './config.js';

export const CUSTOMER_SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000;
export const MAX_WHATSAPP_TEXT_LENGTH = 4096;

export function isWithinCustomerServiceWindow(lastCustomerAt: string | null, nowMs: number): boolean {
  if (!lastCustomerAt) return false;
  const lastMs = Date.parse(lastCustomerAt);
  if (!Number.isFinite(lastMs)) return false;
  if (lastMs > nowMs) return true;
  return nowMs - lastMs < CUSTOMER_SERVICE_WINDOW_MS;
}

export function parseRetryAfterMs(headerValue: string | null, nowMs: number): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (/^\d+$/.test(trimmed)) {
    return Math.min(Number(trimmed) * 1000, 60_000);
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.min(Math.max(0, dateMs - nowMs), 60_000);
  }
  return null;
}

export interface MetaWhatsAppAdapterOptions {
  http?: typeof fetch;
  clock?: () => number;
  random?: () => number;
}

export class MetaWhatsAppAdapter implements ChannelOutboundTransport {
  readonly provider = 'whatsapp' as const;
  private readonly repository: WhatsAppRepository;
  private readonly http: typeof fetch;
  private readonly clock: () => number;
  private readonly random: () => number;

  constructor(
    private readonly sqlite: SqliteDatabase,
    private readonly config: MetaWhatsAppConfig,
    options: MetaWhatsAppAdapterOptions = {}
  ) {
    this.repository = new WhatsAppRepository(sqlite);
    this.http = options.http ?? fetch;
    this.clock = options.clock ?? (() => Date.now());
    this.random = options.random ?? (() => Math.random());
  }

  async dispatch(request: OutboundDispatchRequest): Promise<OutboundDispatchResult> {
    const finish = (
      state: OutboundDispatchResult['state'],
      errorCode?: string,
      providerMessageId: string | null = null
    ): OutboundDispatchResult => {
      const result: OutboundDispatchResult = {
        state,
        providerMessageId,
        ...(errorCode ? { errorCode } : {})
      };
      this.repository.finishSend(request, result);
      return result;
    };

    const initialTarget = this.repository.getSendTarget(request);
    if (!initialTarget) {
      return finish('CANCELLED', 'WHATSAPP_ROUTE_OR_EPOCH_CHANGED');
    }

    const recipientDigits = initialTarget.recipient.replace(/^\+/, '');
    if (!/^[1-9]\d{6,14}$/.test(recipientDigits)) {
      return finish('CANCELLED', 'WHATSAPP_INVALID_RECIPIENT');
    }

    if (!initialTarget.templateName && Array.from(initialTarget.body).length > MAX_WHATSAPP_TEXT_LENGTH) {
      return finish('FAILED', 'WHATSAPP_MESSAGE_TOO_LONG');
    }

    const endpoint = `${this.config.graphBaseUrl}/${this.config.graphApiVersion}/${initialTarget.phoneNumberId}/messages`;

    let attempt: Promise<Response> | undefined;
    let attemptsCount = initialTarget.attempts;

    try {
      const blockedReason = this.sqlite.withImmediateTransaction((db) => {
        const fresh = this.repository.getSendTarget(request, db);
        if (
          !fresh ||
          fresh.account !== initialTarget.account ||
          fresh.phoneNumberId !== initialTarget.phoneNumberId ||
          fresh.recipient !== initialTarget.recipient
        ) {
          return 'WHATSAPP_ROUTE_OR_EPOCH_CHANGED';
        }
        attemptsCount = fresh.attempts;

        const nowMs = this.clock();
        const inWindow = isWithinCustomerServiceWindow(fresh.lastCustomerAt, nowMs);
        if (!inWindow && !fresh.templateName) {
          return 'WHATSAPP_WINDOW_CLOSED';
        }

        const payload = fresh.templateName
          ? {
              messaging_product: 'whatsapp',
              recipient_type: 'individual',
              to: recipientDigits,
              type: 'template',
              template: {
                name: fresh.templateName,
                language: { code: fresh.templateLanguage ?? 'pt_BR' }
              }
            }
          : {
              messaging_product: 'whatsapp',
              recipient_type: 'individual',
              to: recipientDigits,
              type: 'text',
              text: {
                preview_url: false,
                body: fresh.body
              }
            };

        // Initiate the HTTP request under the same SQLite write lock as authority transitions.
        attempt = this.http(endpoint, {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(this.config.timeoutMs),
          headers: {
            authorization: `Bearer ${this.config.accessToken}`,
            'content-type': 'application/json'
          },
          body: JSON.stringify(payload)
        });
        return undefined;
      });

      if (blockedReason) {
        return finish('CANCELLED', blockedReason);
      }

      const response = await attempt!;

      if (response.status === 429 || response.status === 503) {
        const nowMs = this.clock();
        const errorCode = response.status === 429 ? 'WHATSAPP_RATE_LIMITED' : 'WHATSAPP_HTTP_503';
        if (attemptsCount < this.config.maxRetries) {
          const retryAfter = parseRetryAfterMs(response.headers.get('retry-after'), nowMs);
          const baseBackoff = Math.min(30_000, 1000 * 2 ** Math.max(0, attemptsCount - 1));
          const jitter = Math.floor(this.random() * 500);
          const delayMs = retryAfter !== null ? retryAfter + jitter : baseBackoff + jitter;
          this.repository.scheduleRetry(request, delayMs, errorCode);
          return { state: 'FAILED', providerMessageId: null, errorCode };
        }
        return finish('FAILED', errorCode);
      }

      if (response.status >= 400 && response.status < 500 && response.status !== 408) {
        return finish('FAILED', `WHATSAPP_HTTP_${response.status}`);
      }

      if (!response.ok) {
        return finish('UNKNOWN', 'WHATSAPP_AMBIGUOUS_RESPONSE');
      }

      const parsed = (await response.json()) as {
        messages?: Array<{ id?: unknown }>;
      };
      const messageId = parsed.messages?.[0]?.id;
      if (typeof messageId !== 'string' || messageId.length === 0 || messageId.length > 512) {
        return finish('UNKNOWN', 'WHATSAPP_INVALID_RESPONSE');
      }

      return finish('ACCEPTED', undefined, messageId);
    } catch {
      void attempt?.catch(() => undefined);
      return finish('UNKNOWN', 'WHATSAPP_AMBIGUOUS_RESPONSE');
    }
  }
}
