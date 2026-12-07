// Роли и территориальные права проверяются из хранилища при каждом запросе.
import { getJson, putJson, listKeys } from './kv.mjs';
import { normalizeEmail, emailKey, isAdmin, isManager } from './auth.mjs';

const key = email => `managers/${emailKey(email)}.json`;
const text = s => String(s || '').normalize('NFKC').trim().toLocaleLowerCase('ru').replace(/ё/g, 'е').replace(/\s+/g, ' ');
export const territoryKey = t => JSON.stringify([text(t.region), text(t.locality)]);
export const validTerritory = t => t && typeof t.region === 'string' && typeof t.locality === 'string' &&
  t.region.trim().length >= 2 && t.region.trim().length <= 120 && t.locality.trim().length >= 2 && t.locality.trim().length <= 160 && !/[\x00-\x1f]/.test(t.region + t.locality);

export async function staffOf(email) {
  email = normalizeEmail(email);
  if (isAdmin(email)) return { role: 'admin', email, territories: [] };
  const record = await getJson(key(email));
  if (record) return record.active === true ? { role: 'manager', email, territories: (record.territories || []).filter(validTerritory) } : null;
  // После явного задания ADMIN_EMAILS прежний менеджер без назначений не получает общий доступ.
  return isManager(email) ? { role: 'manager', email, territories: [] } : null;
}
export async function listManagers() {
  return (await Promise.all((await listKeys('managers/')).map(getJson))).filter(Boolean);
}
export const saveManager = record => putJson(key(record.email), record);
export const managerRecord = email => getJson(key(email));

export function canSeeCompany(session, company) {
  if (session.role === 'admin') return true;
  return session.role === 'manager' && Boolean(company?.locationVerifiedAt) && validTerritory(company) &&
    session.territories.some(t => territoryKey(t) === territoryKey(company));
}
export const canSeeOrder = (session, order, registrations) => session.role === 'admin' ||
  canSeeCompany(session, registrations.find(r => r.company.inn === order.company.inn)?.company);

export function orderView(order, session) {
  const { key, consent, coefficient, ...rest } = order;
  return session.role === 'admin' ? { ...rest, coefficient } : rest;
}
