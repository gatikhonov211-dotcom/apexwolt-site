import crypto from 'node:crypto';
import { getJson, updateJson, remove } from './kv.mjs';

const CODE_TTL = 10 * 60_000;
const RESEND_AFTER = 60_000;
const MAX_ATTEMPTS = 5;
const STAFF_TTL = 4 * 3600_000;
const PARTNER_TTL = 24 * 3600_000;
const MAX_SESSIONS = 6;

const secret = () => {
  const s = process.env.AUTH_SECRET;
  if (!s || s.length < 32) throw Object.assign(new Error('Вход временно недоступен'), { code: 'config' });
  return s;
};
const hmac = value => crypto.createHmac('sha256', secret()).update(value).digest('base64url');
const equal = (a, b) => a.length === b.length && crypto.timingSafeEqual(a, b);

export const normalizeEmail = email => typeof email === 'string' ? email.trim().toLowerCase() : '';
export function isValidEmail(email) {
  if (email.length > 254) return false;
  const [local, domain, extra] = email.split('@');
  if (!local || local.length > 64 || !domain || extra !== undefined) return false;
  const atom = /^[\p{L}\p{N}!#$%&'*+\-/=?^_`{|}~]+$/u;
  const label = /^[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,61}[\p{L}\p{N}])?$/u;
  const labels = domain.split('.');
  return local.split('.').every(part => atom.test(part)) && labels.length > 1 && labels.every(part => label.test(part));
}

export const emailKey = email => crypto.createHmac('sha256', secret()).update(`email:${normalizeEmail(email)}`).digest('hex').slice(0, 32);
const codeKey = email => `codes/${emailKey(email)}.json`;
const codeHash = (email, code) => hmac(`code:${normalizeEmail(email)}:${code}`);
const pwKey = email => `passwords/${emailKey(email)}.json`;

export const managerEmails = () => (process.env.MANAGER_EMAILS || '').split(',').map(normalizeEmail).filter(Boolean);
export const isManager = email => managerEmails().includes(normalizeEmail(email));
export const adminEmails = () => (process.env.ADMIN_EMAILS === undefined ? managerEmails() : process.env.ADMIN_EMAILS.split(',').map(normalizeEmail).filter(Boolean));
export const isAdmin = email => adminEmails().includes(normalizeEmail(email));

export function issueCode(email, now = Date.now()) {
  return updateJson(codeKey(email), previous => {
    if (previous && now - previous.sentAt < RESEND_AFTER) return { result: { wait: Math.ceil((RESEND_AFTER - (now - previous.sentAt)) / 1000) } };
    const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
    return { value: { hash: codeHash(email, code), sentAt: now, expires: now + CODE_TTL, attempts: 0 }, result: { code } };
  });
}

export function checkCode(email, code, now = Date.now()) {
  return updateJson(codeKey(email), rec => {
    if (!rec?.hash || now >= rec.expires) return { result: 'Код устарел — запросите новый' };
    if (rec.attempts >= MAX_ATTEMPTS) return { result: 'Слишком много попыток — запросите новый код' };
    if (equal(Buffer.from(rec.hash), Buffer.from(codeHash(email, code)))) return { value: { ...rec, hash: null }, result: true };
    return { value: { ...rec, attempts: rec.attempts + 1 }, result: 'Неверный код' };
  });
}

export function signToken(payload, now = Date.now()) {
  const exp = now + (payload.role === 'partner' ? PARTNER_TTL : STAFF_TTL);
  const body = Buffer.from(JSON.stringify({ ...payload, v: 2, iat: now, exp })).toString('base64url');
  return `${body}.${hmac(`token:${body}`)}`;
}

export function verifyToken(token, now = Date.now()) {
  if (typeof token !== 'string' || token.length > 2048 || !/^[\w-]+\.[\w-]{43}$/.test(token)) return null;
  const [body, sig] = token.split('.');
  if (!equal(Buffer.from(sig), Buffer.from(hmac(`token:${body}`)))) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    return p.v === 2 && p.iat <= now && p.exp > now && typeof p.sid === 'string' && typeof p.sub === 'string' ? p : null;
  } catch { return null; }
}

const hasSession = (record, grant) => (record?.sessions || []).some(s => s.id === grant.sid && s.exp > Date.now());

export async function createSession(email, role, method, passwordHash) {
  const now = Date.now();
  const sid = crypto.randomBytes(24).toString('base64url');
  const token = signToken({ sub: email, role, sid, method }, now);
  const { exp } = verifyToken(token, now);
  return updateJson(pwKey(email), rec => {
    if (method === 'password' && (!passwordHash || rec?.hash !== passwordHash)) return { result: null };
    const sessions = (rec?.sessions || []).filter(s => s.exp > now).slice(1 - MAX_SESSIONS);
    return { value: { ...rec, sessions: [...sessions, { id: sid, exp }] }, result: { token, expiresAt: exp } };
  });
}

export async function trackedSession(token) {
  const grant = verifyToken(token);
  return grant && hasSession(await getJson(pwKey(grant.sub)), grant) ? grant : null;
}

export function canViewDistribution(email) {
  const owner = normalizeEmail(process.env.DISTRIBUTION_ADMIN_EMAIL);
  return Boolean(owner) && owner === normalizeEmail(email) && isAdmin(email);
}

export function createDistributionGrant(grant) {
  const expiresAt = Math.min(grant.exp, Date.now() + 60 * 60_000);
  const body = Buffer.from(JSON.stringify({ sub: grant.sub, sid: grant.sid, expiresAt })).toString('base64url');
  return { access: body + '.' + hmac('distribution:' + body) };
}

export async function verifyDistributionGrant(access) {
  if (typeof access !== 'string' || !/^[\w-]{1,700}\.[\w-]{43}$/.test(access)) return false;
  const [body, signature] = access.split('.');
  if (!equal(Buffer.from(signature), Buffer.from(hmac('distribution:' + body)))) return false;
  let grant;
  try { grant = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); }
  catch { return false; }
  if (!grant || typeof grant.sub !== 'string' || typeof grant.sid !== 'string' ||
      !(grant.expiresAt > Date.now()) || !canViewDistribution(grant.sub)) return false;
  return hasSession(await getJson(pwKey(grant.sub)), grant) ? grant.expiresAt : false;
}

export function revokeSession(grant) {
  return updateJson(pwKey(grant.sub), rec => {
    if (!hasSession(rec, grant)) return {};
    return { value: { ...rec, sessions: rec.sessions.filter(s => s.id !== grant.sid) } };
  });
}

export function revokeSessions(email) {
  return updateJson(pwKey(email), rec => rec?.sessions?.length ? { value: { ...rec, sessions: [] } } : {});
}

export const verifiedRecently = grant => grant.method === 'email' && Date.now() - grant.iat <= CODE_TTL;

// Existing password records use the original scrypt parameters. New records carry a version.
const PW_MIN = 12;
const PW_MAX = 128;
const PW_MAX_FAILS = 10;
const PW_LOCK = 15 * 60_000;
const scrypt = (password, salt, version) => new Promise((resolve, reject) => {
  const options = version === 2 ? { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 } : { N: 16384, r: 8, p: 1 };
  crypto.scrypt(password.normalize('NFKC'), salt, 32, options, (err, key) => err ? reject(err) : resolve(key));
});

export const passwordProblem = password => {
  if (typeof password !== 'string' || password.length < PW_MIN) return `Пароль — не короче ${PW_MIN} символов`;
  if (password.length > PW_MAX) return `Пароль — не длиннее ${PW_MAX} символов`;
  if (/^\d+$/.test(password) || /^(.)\1+$/.test(password)) return 'Слишком простой пароль — добавьте буквы';
  return null;
};

export const hasPassword = async email => Boolean((await getJson(pwKey(email)))?.hash);
export const removePassword = email => remove(pwKey(email));

export async function setPassword(grant, password) {
  const salt = crypto.randomBytes(16);
  const hash = (await scrypt(password, salt, 2)).toString('base64url');
  const sid = crypto.randomBytes(24).toString('base64url');
  const token = signToken({ sub: grant.sub, role: grant.role, sid, method: 'password' });
  const { exp } = verifyToken(token);
  return updateJson(pwKey(grant.sub), rec => {
    if (!hasSession(rec, grant) || !verifiedRecently(grant)) return { result: null };
    const value = { salt: salt.toString('base64url'), hash, version: 2, setAt: new Date().toISOString(), fails: 0, lockedUntil: 0, sessions: [{ id: sid, exp }] };
    return { value, result: { token, expiresAt: exp } };
  });
}

export async function checkPassword(email, password, now = Date.now()) {
  const wrong = 'Неверный email или пароль';
  const key = pwKey(email);
  const rec = await getJson(key);
  if (!rec?.hash) {
    await scrypt(password, crypto.randomBytes(16), 2);
    return { error: wrong };
  }
  const locked = until => ({ error: `Слишком много попыток — подождите ${Math.ceil((until - now) / 60_000)} мин или войдите по коду из письма` });
  if (rec.lockedUntil > now) return locked(rec.lockedUntil);
  const valid = equal(await scrypt(password, Buffer.from(rec.salt, 'base64url'), rec.version), Buffer.from(rec.hash, 'base64url'));
  return updateJson(key, latest => {
    if (latest?.hash !== rec.hash) return { result: { error: wrong } };
    if (latest.lockedUntil > now) return { result: locked(latest.lockedUntil) };
    if (valid) return { ...(latest.fails ? { value: { ...latest, fails: 0, lockedUntil: 0 } } : {}), result: { hash: rec.hash } };
    const fails = (latest.fails || 0) + 1;
    const until = fails >= PW_MAX_FAILS ? now + PW_LOCK : 0;
    return { value: { ...latest, fails: until ? 0 : fails, lockedUntil: until }, result: until ? locked(until) : { error: wrong } };
  });
}
