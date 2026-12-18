// Данные B2B поверх хранилища kv.mjs (Object Storage в облаке, файлы backend/data/kv локально):
//   registrations/<ИНН>.json  — заявка организации: реквизиты, контакт, статус, коэффициент
//   users/<ключ email>.json   — доступ партнёра: email → одобренные ИНН и заявки из кабинета
//   costs.json                — закупочная стоимость по артикулам (загружает менеджер из Excel)
//   codes/<ключ email>.json   — одноразовые коды входа (auth.mjs)
// Закупочная стоимость и коэффициенты никогда не попадают в публичные данные сайта.
import { getJson, putJson, updateJson, listKeys } from './kv.mjs';

const regKey = inn => `registrations/${inn}.json`;
const userKey = emailKey => `users/${emailKey}.json`;

export async function getRegistration(inn) {
  return getJson(regKey(inn));
}

export async function findRegistrationByInn(inn) {
  const r = await getRegistration(inn);
  return r && r.status !== 'rejected' ? r : null;
}

export async function createRegistration(record) {
  return updateJson(regKey(record.company.inn), previous =>
    previous && previous.status !== 'rejected' ? { result: false } : { value: record, result: true }
  );
}

export async function saveRegistration(record) {
  return putJson(regKey(record.company.inn), record);
}

export async function listRegistrations() {
  const keys = await listKeys('registrations/');
  const list = await Promise.all(keys.map(k => getJson(k)));
  return list.filter(Boolean).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

// Старые записи содержали только один inn. При первой правке сохраняем и его.
function companyInns(user) {
  return user?.inns ?? (user?.inn ? [user.inn] : []);
}

export async function getUser(key) {
  const user = await getJson(userKey(key));
  return user && { ...user, inns: companyInns(user) };
}

export async function setCompanyAccess(key, record) {
  const { inn } = record.company;
  return updateJson(userKey(key), previous => {
    const inns = new Set(companyInns(previous));
    const pending = new Set(previous?.pending || []);
    const hadAccess = inns.has(inn);
    if (record.status === 'approved') inns.add(inn);
    if (record.status === 'rejected') inns.delete(inn);
    if (record.status === 'pending') pending.add(inn);
    else pending.delete(inn);
    if (!previous && record.status === 'rejected') return {};
    return {
      value: { email: record.contact.email, role: 'partner', inns: [...inns], pending: [...pending] },
      result: hadAccess && !inns.size
    };
  });
}

export async function getCosts() {
  return (await getJson('costs.json')) || { costs: {}, count: 0, updatedAt: null, source: null };
}

export async function saveCosts(doc) {
  return putJson('costs.json', doc);
}

// ---------- заявки на товары ----------
//   orders/<дата-время>_<номер>.json — заявка из корзины сайта (ключ с датой — список сразу по порядку)
const orderKey = o => `orders/${o.createdAt.replace(/[:.]/g, '-')}_${o.id}.json`;

export async function saveOrder(order) {
  return putJson(order.key || (order.key = orderKey(order)), order);
}

export async function listOrders(limit = 300) {
  const keys = (await listKeys('orders/')).sort().reverse().slice(0, limit);
  return (await Promise.all(keys.map(k => getJson(k)))).filter(Boolean);
}

export async function findOrder(id) {
  const key = (await listKeys('orders/')).find(k => k.endsWith(`_${id}.json`));
  return key ? getJson(key) : null;
}
