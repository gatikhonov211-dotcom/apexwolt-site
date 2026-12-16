import { createHash, timingSafeEqual } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { getJson, updateJson } from './kv.mjs';

const key = 'distribution/overview.json';
const maximumEncodedSize = 1_800_000;
const digest = value => createHash('sha256').update(value).digest();
const error = (status, message) => Object.assign(new Error(message), { status });

export async function saveOverview(event, body) {
  const secret = process.env.DISTRIBUTION_SYNC_SECRET;
  if (!secret || secret.length < 32) throw error(503, 'Синхронизация дашборда ещё не настроена');
  const auth = event.headers?.authorization || event.headers?.Authorization || '';
  if (event.headers?.origin || event.headers?.Origin || typeof auth !== 'string' ||
      !timingSafeEqual(digest(auth), digest('Distribution ' + secret))) throw error(401, 'Доступ запрещён');

  const { payload, generatedAt } = body;
  const generated = Date.parse(generatedAt);
  if (typeof payload !== 'string' || payload.length > maximumEncodedSize || !/^[A-Za-z0-9+/]+={0,2}$/.test(payload) ||
      typeof generatedAt !== 'string' || !Number.isFinite(generated) || Math.abs(Date.now() - generated) > 600_000) {
    throw error(422, 'Неверный формат снимка дашборда');
  }
  try {
    const overview = JSON.parse(gunzipSync(Buffer.from(payload, 'base64'), { maxOutputLength: 16_000_000 }));
    const data = overview.data;
    if (data !== null && (!data || !Number.isFinite(Date.parse(data.updatedAt)) ||
        !['sales', 'orders', 'debt', 'unassigned', 'stock'].every(field => Array.isArray(data[field])))) throw Error();
    if (!Array.isArray(overview.profitability?.entries) || !Array.isArray(overview.profitability?.sales)) throw Error();
  } catch {
    throw error(422, 'Не удалось прочитать снимок дашборда');
  }
  const version = digest(payload).toString('hex');
  await updateJson(key, previous => {
    if (previous?.version === version || Date.parse(previous?.generatedAt) > generated) return {};
    return { value: { version, generatedAt, syncedAt: new Date().toISOString(), payload } };
  });
}

export async function getOverview(knownVersion) {
  const saved = await getJson(key);
  if (!saved) return { version: null, syncedAt: null };
  const { version, syncedAt, payload } = saved;
  return version === knownVersion ? { version, syncedAt } : { version, syncedAt, payload };
}
