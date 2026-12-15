import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { ValidationError } from '@maia/domain';

const scryptAsync = promisify(scrypt);
const KEY_LENGTH = 64;

/** Hashes a password using Node.js built-in scrypt with a random 16-byte salt. */
export async function hashPassword(password: string): Promise<string> {
  if (password.length < 10) {
    throw new ValidationError('Password must be at least 10 characters long', 'PASSWORD_TOO_SHORT');
  }
  const salt = randomBytes(16).toString('hex');
  const derived = (await scryptAsync(password, salt, KEY_LENGTH)) as Buffer;
  return `scrypt$${salt}$${derived.toString('hex')}`;
}

/** Verifies a password against a stored scrypt hash in constant time. */
export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') {
    return false;
  }
  const salt = parts[1];
  const expectedHex = parts[2];
  if (!salt || !expectedHex) {
    return false;
  }
  const expected = Buffer.from(expectedHex, 'hex');
  const derived = (await scryptAsync(password, salt, expected.length)) as Buffer;
  return timingSafeEqual(derived, expected);
}
