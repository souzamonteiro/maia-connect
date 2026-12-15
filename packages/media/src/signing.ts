import { createHmac, timingSafeEqual } from 'node:crypto';

export interface SignedMediaClaims {
  tenantId: string;
  attachmentId: string;
  userId: string;
  exp: number;
}

/** Creates a short-lived HMAC-SHA256 signed download token bound to tenant, attachment, user, and expiry. */
export function createSignedMediaToken(
  claims: Omit<SignedMediaClaims, 'exp'>,
  secret: string,
  ttlSeconds = 60,
  nowMs = Date.now()
): { token: string; expiresAt: string } {
  const exp = Math.floor(nowMs / 1000) + Math.min(Math.max(ttlSeconds, 10), 300);
  const payload: SignedMediaClaims = { ...claims, exp };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = createHmac('sha256', secret).update(payloadB64).digest('base64url');
  return {
    token: `${payloadB64}.${sig}`,
    expiresAt: new Date(exp * 1000).toISOString()
  };
}

/** Verifies HMAC signature and expiration in constant time. Returns null on any tampering or expiry. */
export function verifySignedMediaToken(
  token: string,
  secret: string,
  nowMs = Date.now()
): SignedMediaClaims | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, providedSig] = parts;
  if (!payloadB64 || !providedSig) return null;

  const expectedSig = createHmac('sha256', secret).update(payloadB64).digest('base64url');
  const a = Buffer.from(providedSig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as Partial<SignedMediaClaims>;
    if (
      typeof parsed.tenantId !== 'string' ||
      typeof parsed.attachmentId !== 'string' ||
      typeof parsed.userId !== 'string' ||
      typeof parsed.exp !== 'number'
    ) {
      return null;
    }
    if (Math.floor(nowMs / 1000) > parsed.exp) {
      return null;
    }
    return {
      tenantId: parsed.tenantId,
      attachmentId: parsed.attachmentId,
      userId: parsed.userId,
      exp: parsed.exp
    };
  } catch {
    return null;
  }
}
