export const DEFAULT_META_GRAPH_BASE_URL = 'https://graph.facebook.com';
export const DEFAULT_META_GRAPH_VERSION = 'v22.0';

export interface MetaWhatsAppConfig {
  appSecret: string;
  verifyToken: string;
  accessToken: string;
  graphBaseUrl: string;
  graphApiVersion: string;
  timeoutMs: number;
  maxRetries: number;
  simulatorMode: boolean;
}

export function isLocalOrPrivateGraphHost(hostname: string): boolean {
  if (hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1') return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
  return false;
}

export function resolveMetaWhatsAppConfig(
  env: NodeJS.ProcessEnv,
  options: { simulatorMode: boolean; defaultLocalOrigin?: string }
): MetaWhatsAppConfig {
  const simulatorMode = options.simulatorMode;
  const appSecret = (env.WHATSAPP_APP_SECRET ?? '').trim() ||
    (simulatorMode ? 'dev-meta-simulator-app-secret' : '');
  const verifyToken = (env.WHATSAPP_VERIFY_TOKEN ?? '').trim() ||
    (simulatorMode ? 'dev-meta-simulator-verify-token' : '');
  const accessToken = (env.WHATSAPP_ACCESS_TOKEN ?? '').trim() ||
    (simulatorMode ? 'dev-meta-simulator-access-token' : '');

  const fallbackGraphBase = simulatorMode && options.defaultLocalOrigin
    ? `${options.defaultLocalOrigin.replace(/\/+$/, '')}/_emulator/graph`
    : DEFAULT_META_GRAPH_BASE_URL;
  const graphBaseUrl = ((env.WHATSAPP_GRAPH_BASE_URL ?? '').trim() || fallbackGraphBase).replace(/\/+$/, '');
  const graphApiVersion = (env.WHATSAPP_GRAPH_API_VERSION ?? '').trim() || DEFAULT_META_GRAPH_VERSION;
  const timeoutMs = Number(env.WHATSAPP_TIMEOUT_MS ?? 8000);
  const maxRetries = Number(env.WHATSAPP_MAX_RETRIES ?? 4);

  if (!appSecret || !verifyToken || !accessToken) {
    throw new Error('WHATSAPP_APP_SECRET, WHATSAPP_VERIFY_TOKEN, and WHATSAPP_ACCESS_TOKEN are required');
  }
  if (!/^v\d+\.\d+$/.test(graphApiVersion)) {
    throw new Error('WHATSAPP_GRAPH_API_VERSION must match v<major>.<minor> (e.g. v22.0)');
  }

  let parsed: URL;
  try {
    parsed = new URL(graphBaseUrl);
  } catch {
    throw new Error('WHATSAPP_GRAPH_BASE_URL must be a valid URL');
  }

  if (parsed.protocol !== 'https:') {
    if (!simulatorMode || parsed.protocol !== 'http:' || !isLocalOrPrivateGraphHost(parsed.hostname)) {
      throw new Error('WHATSAPP_GRAPH_BASE_URL must use https (http is allowed only for local hosts in whatsapp_simulator mode)');
    }
  }

  if (!Number.isFinite(timeoutMs) || timeoutMs < 100 || timeoutMs > 60_000) {
    throw new Error('WHATSAPP_TIMEOUT_MS must be between 100 and 60000');
  }
  if (!Number.isInteger(maxRetries) || maxRetries < 1 || maxRetries > 10) {
    throw new Error('WHATSAPP_MAX_RETRIES must be an integer between 1 and 10');
  }

  return {
    appSecret,
    verifyToken,
    accessToken,
    graphBaseUrl,
    graphApiVersion,
    timeoutMs,
    maxRetries,
    simulatorMode
  };
}
