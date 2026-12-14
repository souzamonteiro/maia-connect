import twilio from 'twilio';
import type { ChannelOutboundTransport, OutboundDispatchRequest, OutboundDispatchResult } from '@maia/domain';
import { TwilioRepository, type SqliteDatabase } from '@maia/persistence';

export const inboundPath = '/webhooks/twilio/whatsapp';
export const statusPath = '/webhooks/twilio/whatsapp/status';
export const messageSidPattern = /^(SM|MM)[a-fA-F0-9]{32}$/;
export const whatsappAddressPattern = /^whatsapp:\+[1-9]\d{1,14}$/;

interface TwilioConfig {
  accountSid: string;
  authToken: string;
  sender: string;
  publicOrigin: string;
}

export function twilioConfig(env: NodeJS.ProcessEnv): TwilioConfig {
  const config = {
    accountSid: env.TWILIO_ACCOUNT_SID ?? '',
    authToken: env.TWILIO_AUTH_TOKEN ?? '',
    sender: env.TWILIO_SANDBOX_NUMBER ?? '',
    publicOrigin: env.TWILIO_PUBLIC_ORIGIN ?? ''
  };
  const origin = new URL(config.publicOrigin);
  if (!/^AC[a-fA-F0-9]{32}$/.test(config.accountSid) || !config.authToken.trim() ||
      !whatsappAddressPattern.test(`whatsapp:${config.sender}`) || origin.protocol !== 'https:' ||
      config.publicOrigin !== origin.origin) {
    throw new Error('Invalid Twilio Sandbox configuration');
  }
  return config;
}

export function validateTwilioRequest(
  config: TwilioConfig, signature: string, path: string, parameters: Record<string, string>
): boolean {
  return twilio.validateRequest(config.authToken, signature, config.publicOrigin + path, parameters);
}

export class TwilioSandboxTransport implements ChannelOutboundTransport {
  readonly provider = 'twilio';
  private readonly repository: TwilioRepository;
  private readonly endpoint: string;
  private readonly authorization: string;

  constructor(
    private readonly sqlite: SqliteDatabase,
    private readonly config: TwilioConfig,
    private readonly http: typeof fetch = fetch
  ) {
    this.repository = new TwilioRepository(sqlite);
    this.endpoint = `https://api.twilio.com/2010-04-01/Accounts/${config.accountSid}/Messages`;
    this.authorization = `Basic ${Buffer.from(`${config.accountSid}:${config.authToken}`).toString('base64')}`;
  }

  private request(url: string, options: RequestInit = {}): Promise<Response> {
    return this.http(url, {
      ...options,
      redirect: 'error',
      signal: AbortSignal.timeout(6_000),
      headers: { authorization: this.authorization }
    });
  }

  async dispatch(input: OutboundDispatchRequest): Promise<OutboundDispatchResult> {
    const finish = (state: OutboundDispatchResult['state'], errorCode?: string, sid: string | null = null) => {
      const result = { state, providerMessageId: sid, ...(errorCode ? { errorCode } : {}) };
      this.repository.finish(input, result);
      return result;
    };
    const target = this.repository.sendTarget(input);
    if (!target || target.account !== this.config.accountSid || target.sender !== this.config.sender) {
      return finish('CANCELLED', 'TWILIO_ROUTE_OR_EPOCH_CHANGED');
    }
    if (!target.inboundSid || !messageSidPattern.test(target.inboundSid)) {
      return finish('CANCELLED', 'TWILIO_WINDOW_UNVERIFIED');
    }
    let receivedAt: number;
    try {
      const lookup = await this.request(`${this.endpoint}/${target.inboundSid}.json`);
      if (!lookup.ok) return finish('FAILED', 'TWILIO_INBOUND_LOOKUP_FAILED');
      const inbound = await lookup.json() as Record<string, unknown>;
      if (inbound.sid !== target.inboundSid || inbound.account_sid !== target.account ||
          inbound.direction !== 'inbound' || inbound.from !== `whatsapp:${target.recipient}` ||
          inbound.to !== `whatsapp:${target.sender}` || typeof inbound.date_created !== 'string') {
        return finish('CANCELLED', 'TWILIO_WINDOW_UNVERIFIED');
      }
      receivedAt = Date.parse(inbound.date_created);
    } catch {
      return finish('FAILED', 'TWILIO_INBOUND_LOOKUP_FAILED');
    }

    if (Buffer.byteLength(target.body, 'utf8') > 1600 * 4 || Array.from(target.body).length > 1600) {
      return finish('FAILED', 'TWILIO_MESSAGE_TOO_LONG');
    }
    if (!whatsappAddressPattern.test(`whatsapp:${target.recipient}`)) {
      return finish('CANCELLED', 'TWILIO_INVALID_RECIPIENT');
    }
    const body = new URLSearchParams({
      From: `whatsapp:${target.sender}`,
      To: `whatsapp:${target.recipient}`,
      Body: target.body,
      StatusCallback: `${this.config.publicOrigin}${statusPath}?outbox_id=${input.outboxId}`
    });
    let attempt: Promise<Response> | undefined;
    try {
      const blocked = this.sqlite.withImmediateTransaction((db) => {
        const fresh = this.repository.sendTarget(input, db);
        if (!fresh || fresh.inboundSid !== target.inboundSid || fresh.recipient !== target.recipient ||
            fresh.account !== target.account || fresh.sender !== target.sender) return 'TWILIO_ROUTE_OR_EPOCH_CHANGED';
        const now = Date.now();
        if (!Number.isFinite(receivedAt) || receivedAt > now || now - receivedAt >= 86_400_000) {
          return 'TWILIO_WINDOW_CLOSED';
        }
        // Initiate the call under the same write lock as an authority change. Await it after commit.
        attempt = this.request(`${this.endpoint}.json`, { method: 'POST', body });
        return undefined;
      });
      if (blocked) return finish('CANCELLED', blocked);
      const response = await attempt!;
      if (response.status >= 400 && response.status < 500 && response.status !== 408) {
        return finish('FAILED', `TWILIO_HTTP_${response.status}`);
      }
      if (!response.ok) return finish('UNKNOWN', 'TWILIO_AMBIGUOUS_RESPONSE');
      const accepted = await response.json() as { sid?: unknown };
      if (typeof accepted.sid !== 'string' || !messageSidPattern.test(accepted.sid)) {
        return finish('UNKNOWN', 'TWILIO_INVALID_RESPONSE');
      }
      return finish('ACCEPTED', undefined, accepted.sid);
    } catch {
      // Observe a request started before a SQLite commit failure to avoid an unhandled rejection.
      void attempt?.catch(() => undefined);
      return finish('UNKNOWN', 'TWILIO_AMBIGUOUS_RESPONSE');
    }
  }
}
