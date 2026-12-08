import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
const cost = { N: 32768, r: 8, p: 3, maxmem: 48 * 1024 * 1024 };
const scheme = 'scrypt-v1';
const b64 = bytes => bytes.toString('base64url');
const dummy = `${scheme}.${b64(randomBytes(16))}.${b64(randomBytes(32))}`;
const encodedHash = /^scrypt-v1\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/;

export const opaqueToken = () => b64(randomBytes(32));
export const validToken = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
export const normalizeEmail = value => String(value ?? '').trim().toLowerCase();
export const validEmail = email => email.length <= 254 && /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i.test(email);
export const cleanName = value => String(value ?? '').normalize('NFC').trim();
export const validName = name => name.length > 0 && name.length <= 80 && !/[\x00-\x1f\x7f]/.test(name);
export const acceptablePassword = value => typeof value === 'string' && value.length >= 12 && value.length <= 128;

export async function hashPassword(password) {
  if (!acceptablePassword(password)) throw new TypeError('Passwords must be 12 to 128 characters');
  const salt = randomBytes(16);
  return `${scheme}.${b64(salt)}.${b64(await derive(password, salt, 32, cost))}`;
}

export async function checkPassword(password, encoding) {
  if (typeof password !== 'string' || password.length > 128) return false;
  const match = typeof encoding === 'string' && encodedHash.exec(encoding);
  const [, salt, expected] = match || encodedHash.exec(dummy);
  const actual = await derive(password, Buffer.from(salt, 'base64url'), 32, cost);
  return timingSafeEqual(actual, Buffer.from(expected, 'base64url')) && Boolean(match);
}
