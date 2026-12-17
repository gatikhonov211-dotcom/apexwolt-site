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

const budgetKey = 'distribution/budget-settings.json';
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isDateSerial = n => Number.isInteger(n) && n >= 36526 && n <= 73415;
const isMoney = n => Number.isFinite(n) && n >= 0 && n <= 1e12;
const isDelay = n => Number.isInteger(n) && n >= 0 && n <= 365;
const optional = check => n => n === null || check(n);
const settingRules = {
  opening: optional(n => Number.isFinite(n) && Math.abs(n) <= 1e12),
  rate: optional(n => Number.isFinite(n) && n > 0 && n <= 1e6),
  reserve: isMoney,
  credit: isMoney,
  delay: isDelay,
  funding: optional(n => Number.isFinite(n) && n > 0 && n <= 100),
  withdrawal: isMoney,
  date: optional(isDateSerial),
  shipment: optional(isDateSerial),
  cny: isMoney
};
const monthRules = { sales: optional(isMoney), receipts: optional(isMoney), delay: optional(isDelay) };
const dayRules = { extra: optional(isMoney), payout: optional(isMoney) };

function validateFields(fields, rules) {
  if (!isObject(fields) || Object.entries(fields).some(([name, value]) =>
    !Object.hasOwn(rules, name) || !rules[name](value))) {
    throw error(422, 'Проверьте даты и значения бюджета');
  }
}

function mergePeriods(previous, changes, rules, isMonth) {
  if (!isObject(changes) || Object.keys(changes).length > 1000) {
    throw error(422, 'Проверьте периоды бюджета');
  }
  const result = { ...previous };
  for (const [period, fields] of Object.entries(changes)) {
    const day = Number(period);
    if (String(day) !== period || !isDateSerial(day) ||
        (isMonth && new Date((day - 25569) * 86400000).getUTCDate() !== 1)) {
      throw error(422, 'Неверная дата в бюджете');
    }
    validateFields(fields, rules);
    result[period] = { ...result[period], ...fields };
  }
  return result;
}

export function getBudgetSettings() {
  return getJson(budgetKey);
}

export async function saveBudgetSettings(body) {
  const { revision, asOf, values = {}, months = {}, days = {} } = body;
  if (!Number.isSafeInteger(revision) || revision < 0 || !isDateSerial(asOf)) {
    throw error(422, 'Неверная версия бюджета');
  }
  validateFields(values, settingRules);
  return updateJson(budgetKey, previous => {
    if (revision !== (previous?.revision ?? 0)) {
      throw error(409, 'Бюджет уже изменён. Загрузите обновлённые данные.');
    }
    const settings = {
      revision: revision + 1,
      savedAt: new Date().toISOString(),
      openingAsOf: Object.hasOwn(values, 'opening') ? asOf : previous?.openingAsOf ?? null,
      values: { ...previous?.values, ...values },
      months: mergePeriods(previous?.months, months, monthRules, true),
      days: mergePeriods(previous?.days, days, dayRules, false)
    };
    return { value: settings, result: settings };
  });
}
