// API B2B-платформы APEXWOLT. Переносимый обработчик: локально через server.mjs,
// в проде — Yandex Cloud Function за API Gateway (event.httpMethod / url / queryStringParameters / body).
//
//   GET  /api/health                         — проверка
//   GET  /api/company?inn=…                  — реквизиты по ИНН (DaData)
//   POST /api/register                       — заявка партнёра (статус «на проверке»)
//   POST /api/auth/request   {email}         — код входа на почту (партнёр после одобрения или менеджер)
//   POST /api/auth/verify    {email, code}   — токен сессии
//   POST /api/auth/login     {email, password} — вход по паролю (если пользователь его задал)
//   POST /api/auth/password  {password}      — сменить пароль после подтверждения почтовым кодом
//   POST /api/auth/logout                   — отозвать действующую сессию
//   GET  /api/me                             — кто вошёл
//   GET  /api/prices                         — цены партнёра: закупка × коэффициент организации
//   GET  /api/admin/registrations            — заявки (менеджер)
//   POST /api/admin/registrations/<ИНН>      — {action: approve|reject|update, coefficient}
//   GET  /api/admin/costs                    — сведения о загруженной закупочной стоимости
//   PUT  /api/admin/costs    {costs, source} — загрузить закупочную стоимость {артикул: цена}
//   POST /api/orders                         — заявка на товары из корзины (гость или партнёр; цены партнёра считает сервер)
//   GET  /api/admin/orders                   — заявки на товары (менеджер)
//   POST /api/admin/orders/<номер>  {status} — статус заявки: new | work | done
import crypto from 'node:crypto';
import { isIP } from 'node:net';
import { getOverview, saveOverview, getBudgetSettings, saveBudgetSettings } from './distribution-overview.mjs';
import { companyCardAvailable, saveCompanyCard, getCompanyCard } from './company-documents.mjs';
import { staffOf, listManagers, saveManager, managerRecord, territoryKey, validTerritory, canSeeCompany, canSeeOrder, orderView } from './access.mjs';
import { isValidInn } from './inn.mjs';
import { findPartyByInn, MOCK_PARTIES } from './dadata.mjs';
import { findRegistrationByInn, getRegistration, createRegistration, saveRegistration, listRegistrations, getUser, setCompanyAccess, getCosts, saveCosts, saveOrder, listOrders, findOrder } from './store.mjs';
import { notifyRegistration, sendLoginCode, sendAccessGranted, notifyOrder } from './mailer.mjs';
import { normalizeEmail, isValidEmail, emailKey, adminEmails, canViewDistribution, createDistributionGrant, verifyDistributionGrant, issueCode, checkCode, createSession, trackedSession, revokeSession, revokeSessions, verifiedRecently, passwordProblem, hasPassword, setPassword, checkPassword, removePassword } from './auth.mjs';

const PHONE_RE = /^\+?[\d\s()-]{10,20}$/;
export const COEFFICIENT_MIN = 0.5;
export const COEFFICIENT_MAX = 5;

const allowedOrigins = () => (process.env.ALLOWED_ORIGINS || 'http://localhost:4180,https://b2b.apexwoltshop.ru')
  .split(',').map(s => s.trim()).filter(s => s.startsWith('https://') || (!process.env.S3_BUCKET && /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(s)));

const reply = (statusCode, body, origin) => ({
  statusCode,
  headers: {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    ...(process.env.S3_BUCKET ? { 'Strict-Transport-Security': 'max-age=31536000' } : {}),
    Vary: 'Origin',
    ...(origin && allowedOrigins().includes(origin) ? { 'Access-Control-Allow-Origin': origin } : {}),
    'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '600'
  },
  body: JSON.stringify(body)
});

const httpError = (status, message, extra) => Object.assign(new Error(message), { status, extra });

// Защита лимита DaData и почты от перебора: кеш ответов и ограничение частоты по IP (в памяти экземпляра).
const cache = new Map();
const hits = new Map();
let nextSweep = 0;
const tooMany = (ip, bucket, limit) => {
  const now = Date.now();
  if (now >= nextSweep) {
    for (const [key, entry] of hits) if (entry.until <= now) hits.delete(key);
    nextSweep = now + 60_000;
  }
  const id = bucket + ':' + ip;
  let entry = hits.get(id);
  if (!entry || entry.until <= now) {
    if (hits.size >= 10_000 && !entry) return true;
    entry = { count: 0, until: now + 60_000 };
    hits.set(id, entry);
  }
  if (entry.count >= limit) return true;
  entry.count += 1;
  return false;
};

async function lookupCompany(inn) {
  const cached = cache.get(inn);
  if (cached?.until > Date.now()) return cached.party;
  let party;
  if (process.env.DADATA_MOCK === '1') party = MOCK_PARTIES[inn] || null;
  else {
    if (!process.env.DADATA_TOKEN) throw Object.assign(new Error('Сервис поиска по ИНН не настроен'), { code: 'config' });
    party = await findPartyByInn(inn, process.env.DADATA_TOKEN);
  }
  if (cache.size >= 500) cache.delete(cache.keys().next().value);
  cache.set(inn, { party, until: Date.now() + 15 * 60_000 });
  return party;
}

const clean = v => String(v ?? '').trim();

function locationErrors(b) {
  const errors = {};
  for (const [field, title, max] of [['region', 'регион', 120], ['locality', 'населённый пункт', 160]]) {
    const value = clean(b[field]);
    if (value.length < 2 || value.length > max || /[\r\n\x00-\x1f]/.test(value)) errors[field] = 'Укажите ' + title + ' (от 2 до ' + max + ' символов)';
  }
  if (b.locationConfirmed !== true) errors.locationConfirmed = 'Подтвердите фактический населённый пункт компании';
  return errors;
}

function validateRegistration(b) {
  const errors = locationErrors(b);
  const inn = clean(b.inn);
  if (!isValidInn(inn)) errors.inn = 'Проверьте ИНН: 10 цифр для организации или 12 для ИП';
  if (clean(b.companyName).length < 2) errors.companyName = 'Укажите название организации';
  if (clean(b.contactName).length < 2) errors.contactName = 'Укажите контактное лицо';
  if (!isValidEmail(normalizeEmail(b.email))) errors.email = 'Проверьте email';
  if (!PHONE_RE.test(clean(b.phone))) errors.phone = 'Проверьте телефон';
  if (b.consent !== true) errors.consent = 'Нужно согласие на обработку персональных данных';
  return errors;
}

// Кто вошёл: токен + актуальные права (менеджер из MANAGER_EMAILS, партнёр — одобренная организация).
async function identityOf(email) {
  const staff = await staffOf(email);
  if (staff) return staff;
  const user = await getUser(emailKey(email));
  if (!user?.inns.length) return null;
  const linked = await Promise.all(user.inns.map(getRegistration));
  const registrations = linked.filter(reg => reg?.status === 'approved' && normalizeEmail(reg.contact.email) === email);
  if (!registrations.length) return null;
  return { role: 'partner', email, registrations, pending: user.pending || [] };
}

// Идентификатор выбирает организацию только среди одобренных для текущей почты.
const companyKey = reg => crypto.createHash('sha256')
  .update(JSON.stringify([reg.company.inn, reg.id, reg.createdAt])).digest('hex').slice(0, 32);

function selectedCompany(session, key) {
  const links = session.registrations;
  if (key === undefined && links.length === 1) return links[0];
  const reg = links.find(r => companyKey(r) === key);
  if (!reg) throw httpError(403, 'Выберите доступную организацию в кабинете');
  return reg;
}

function bearer(event) {
  const auth = event.headers?.authorization || event.headers?.Authorization || '';
  return /^Bearer\s+(\S+)$/i.exec(auth)?.[1];
}

async function sessionOf(event) {
  const grant = await trackedSession(bearer(event));
  if (!grant) return null;
  const identity = await identityOf(grant.sub);
  return identity?.role === grant.role ? { ...identity, grant } : null;
}

const requireRole = async (event, role) => {
  const s = await sessionOf(event);
  if (!s) throw httpError(401, 'Войдите заново');
  if (s.role !== role && !(role === 'manager' && s.role === 'admin')) throw httpError(403, 'Недостаточно прав');
  return s;
};

const publicCompany = reg => ({
  key: companyKey(reg), id: reg.id, status: reg.status, name: reg.company.name, inn: reg.company.inn,
  contact: reg.contact.name, position: reg.contact.position || '', email: reg.contact.email, phone: reg.contact.phone,
  region: reg.company.region || '', locality: reg.company.locality || '', locationVerified: Boolean(reg.company.locationVerifiedAt)
});

async function userView(s) {
  const companies = (s.registrations || []).map(publicCompany);
  const pending = await Promise.all((s.pending || []).map(getRegistration));
  const applications = pending
    .filter(reg => reg?.status === 'pending' && normalizeEmail(reg.contact.email) === s.email)
    .map(reg => ({ id: reg.id, name: reg.company.name, inn: reg.company.inn }));
  return {
    role: s.role, email: s.email, distributionAccess: canViewDistribution(s.email),
    territories: s.territories || [], company: companies[0] || null, companies, applications,
    hasPassword: await hasPassword(s.email)
  };
}

// Выдать токен после проверки кода или пароля: права (менеджер / одобренный партнёр) проверяются заново.
async function startSession(email, method, passwordHash) {
  const identity = await identityOf(email);
  if (!identity) throw httpError(403, 'Доступ к кабинету закрыт — свяжитесь с менеджером');
  const session = await createSession(email, identity.role, method, passwordHash);
  if (!session) throw httpError(401, 'Войдите заново');
  return { ok: true, ...session, user: await userView(identity) };
}

const coefficientOf = v => {
  const n = Number(String(v ?? '').replace(',', '.'));
  return Number.isFinite(n) && n >= COEFFICIENT_MIN && n <= COEFFICIENT_MAX ? Math.round(n * 1000) / 1000 : null;
};

let distributionSnapshot;
let distributionLoading;
async function distributionOrders() {
  if (distributionSnapshot && Date.now() - Date.parse(distributionSnapshot.checkedAt) < 15_000) return distributionSnapshot;
  if (!distributionLoading) {
    distributionLoading = listOrders(100).then(records => {
      distributionSnapshot = {
        checkedAt: new Date().toISOString(),
        orders: records.map(({ id, createdAt, status, items, total }) => ({
          id, createdAt, status, total: Number.isFinite(total) ? total : 0,
          quantity: (Array.isArray(items) ? items : []).reduce((sum, item) => sum + (Number(item.qty) || 0), 0)
        }))
      };
      return distributionSnapshot;
    }).finally(() => { distributionLoading = null; });
  }
  return distributionLoading;
}

const routes = {
  'GET health': async () => ({ ok: true, features: { companyCard: await companyCardAvailable() } }),

  'GET admin/managers': async ({ event }) => {
    await requireRole(event, 'admin');
    const territories = new Map();
    for (const r of await listRegistrations()) if (r.company.locationVerifiedAt && validTerritory(r.company)) {
      const t = { region: r.company.region, locality: r.company.locality }; territories.set(territoryKey(t), t);
    }
    return { ok: true, managers: await listManagers(), admins: adminEmails(), territories: [...territories.values()] };
  },
  'POST admin/managers': async ({ event, body }) => {
    const s = await requireRole(event, 'admin');
    const email = normalizeEmail(body.email);
    if (!isValidEmail(email) || adminEmails().includes(email)) throw httpError(422, 'Укажите email менеджера; доступ администратора здесь не меняется');
    if (typeof body.active !== 'boolean' || !Array.isArray(body.territories) || body.territories.length > 100 || !body.territories.every(validTerritory)) throw httpError(422, 'Проверьте список территорий (не больше 100) и статус доступа');
    const territories = [...new Map(body.territories.map(t => { const v = { region: t.region.trim(), locality: t.locality.trim() }; return [territoryKey(v), v]; })).values()];
    const prev = await managerRecord(email);
    const record = { email, name: clean(body.name).slice(0, 120), active: body.active, territories, createdAt: prev?.createdAt || new Date().toISOString(), updatedAt: new Date().toISOString(), updatedBy: s.email };
    await saveManager(record);
    if (!record.active) await revokeSessions(email);
    return { ok: true, manager: record };
  },

  'GET company': async ({ query, ip }) => {
    const inn = clean(query.inn);
    if (!isValidInn(inn)) throw httpError(400, 'Проверьте ИНН: 10 цифр для организации или 12 для ИП');
    if (tooMany(ip, 'inn', 20)) throw httpError(429, 'Слишком много запросов, попробуйте через минуту');
    const company = await lookupCompany(inn);
    if (!company) throw httpError(404, 'Организация с таким ИНН не найдена');
    return { ok: true, company };
  },

  'POST register': async ({ body, ip, event }) => {
    if (tooMany(ip, 'register', 8)) throw httpError(429, 'Слишком много заявок, попробуйте через минуту');
    const account = bearer(event) ? await requireRole(event, 'partner') : null;
    if (account) body.email = account.email;
    const errors = validateRegistration(body);
    if (Object.keys(errors).length) throw httpError(422, 'Проверьте поля формы', { errors });
    const inn = clean(body.inn);
    const existing = await findRegistrationByInn(inn);
    if (existing) throw httpError(409, 'Заявка для этой организации уже подана — свяжитесь с менеджером');
    const record = {
      id: `REG-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
      createdAt: new Date().toISOString(),
      status: 'pending',
      company: { inn, kpp: clean(body.kpp), ogrn: clean(body.ogrn), name: clean(body.companyName), address: clean(body.address),
        region: clean(body.region), locality: clean(body.locality), locationConfirmedAt: new Date().toISOString() },
      contact: { name: clean(body.contactName), position: clean(body.position), email: normalizeEmail(body.email), phone: clean(body.phone) },
      comment: clean(body.comment).slice(0, 1000),
      consent: { personalData: true, at: new Date().toISOString(), ip },
      coefficient: null // ставит менеджер при одобрении
    };
    if (Object.hasOwn(body, 'companyCard')) {
      if (tooMany(ip, 'company-card', 10)) throw httpError(429, 'Слишком много попыток загрузки. Попробуйте через минуту.');
      record.companyCard = await saveCompanyCard(body.companyCard);
    }
    if (!await createRegistration(record)) throw httpError(409, 'Заявка для этой организации уже подана — свяжитесь с менеджером');
    if (account) await setCompanyAccess(emailKey(account.email), record);
    console.log(`[register] новая заявка ${record.id}`);
    await notifyRegistration(record).catch(() => console.error('[mail] Не удалось отправить письмо о регистрации'));
    return { httpStatus: 201, ok: true, id: record.id, status: record.status };
  },

  'POST auth/request': async ({ body, ip }) => {
    const email = normalizeEmail(body.email);
    if (!isValidEmail(email)) throw httpError(422, 'Проверьте email');
    if (tooMany(ip, 'auth', 10)) throw httpError(429, 'Слишком много запросов, попробуйте через минуту');
    // Код уходит только менеджеру или одобренному партнёру; ответ одинаковый, чтобы не раскрывать, кто зарегистрирован.
    const allowed = Boolean(await staffOf(email)) || Boolean((await getUser(emailKey(email)))?.inns.length);
    if (allowed) {
      const res = await issueCode(email);
      if (res.code) {
        const sent = await sendLoginCode(email, res.code).catch(() => false);
        if (!sent) console.warn('[mail] Не удалось отправить код входа');
      }
    }
    return { ok: true, message: 'Если адрес подключён к кабинету, на него придёт код. Проверьте почту и папку «Спам».' };
  },

  'POST auth/verify': async ({ body, ip }) => {
    const email = normalizeEmail(body.email);
    const code = clean(body.code);
    if (!isValidEmail(email) || !/^\d{6}$/.test(code)) throw httpError(422, 'Введите 6 цифр из письма');
    if (tooMany(ip, 'verify', 20)) throw httpError(429, 'Слишком много попыток, подождите минуту');
    const result = await checkCode(email, code);
    if (result !== true) throw httpError(401, result);
    return startSession(email, 'email');
  },

  'POST auth/login': async ({ body, ip }) => {
    const email = normalizeEmail(body.email);
    const password = typeof body.password === 'string' ? body.password : '';
    if (!isValidEmail(email) || !password) throw httpError(422, 'Введите email и пароль');
    if (password.length > 256) throw httpError(401, 'Неверный email или пароль');
    if (tooMany(ip, 'login', 20)) throw httpError(429, 'Слишком много попыток, подождите минуту');
    const result = await checkPassword(email, password);
    if (result.error) throw httpError(401, result.error);
    return startSession(email, 'password', result.hash);
  },

  'POST auth/password': async ({ event, body }) => {
    const s = await sessionOf(event);
    if (!s) throw httpError(401, 'Войдите заново');
    if (!verifiedRecently(s.grant)) throw httpError(403, 'Для смены пароля подтвердите вход кодом из письма.');
    const problem = passwordProblem(body.password);
    if (problem) throw httpError(422, problem);
    const session = await setPassword(s.grant, body.password);
    if (!session) throw httpError(401, 'Войдите заново');
    return { ok: true, ...session, user: await userView(s) };
  },

  'POST auth/logout': async ({ event }) => {
    const grant = await trackedSession(bearer(event));
    if (grant) await revokeSession(grant);
    return { ok: true };
  },

  'GET me': async ({ event }) => {
    const s = await sessionOf(event);
    if (!s) throw httpError(401, 'Войдите заново');
    return { ok: true, user: await userView(s) };
  },

  'GET account/orders': async ({ event, query }) => {
    const session = await requireRole(event, 'partner');
    const reg = selectedCompany(session, query.companyKey);
    const key = companyKey(reg);
    // Старые заказы без ключа доступны только с момента этой регистрации.
    const orders = (await listOrders()).filter(order =>
      order.partner && order.company?.inn === reg.company.inn &&
      normalizeEmail(order.contact?.email) === session.email &&
      (order.companyKey ? order.companyKey === key : order.createdAt >= reg.createdAt)
    ).slice(0, 10).map(({ id, createdAt, status, total, items }) => ({
      id, createdAt, status, total, items: items.map(({ sku, qty, title }) => ({ sku, qty, title }))
    }));
    return { ok: true, companyKey: key, orders };
  },

  'GET prices': async ({ event, query }) => {
    const s = await requireRole(event, 'partner');
    const reg = selectedCompany(s, query.companyKey);
    const k = reg.coefficient;
    const { costs, updatedAt } = await getCosts();
    const prices = Object.create(null);
    if (k) for (const [sku, cost] of Object.entries(costs)) prices[sku] = Math.round(cost * k);
    return { ok: true, companyKey: companyKey(reg), prices, updatedAt, ready: Boolean(k) && Object.keys(prices).length > 0 };
  },

  'GET admin/registrations': async ({ event }) => {
    const s = await requireRole(event, 'manager');
    const registrations = (await listRegistrations()).filter(r => canSeeCompany(s, r.company));
    return { ok: true, registrations: s.role === 'admin' ? registrations : registrations.map(({ id, createdAt, status, company, contact, comment }) => ({ id, createdAt, status, company, contact, comment })) };
  },

  'GET admin/registrations/:inn/company-card': async ({ event, param }) => {
    await requireRole(event, 'admin');
    const reg = await getRegistration(param);
    if (!reg?.companyCard?.id) throw httpError(404, 'Карточка предприятия не прикреплена');
    const document = await getCompanyCard(reg.companyCard.id, param);
    if (!document) throw httpError(404, 'Файл карточки не найден в архиве');
    return { ok: true, document };
  },

  'POST admin/registrations/:inn': async ({ event, body, param }) => {
    const s = await requireRole(event, 'admin');
    const reg = await getRegistration(param);
    if (!reg) throw httpError(404, 'Заявка не найдена');
    const action = clean(body.action);
    const key = emailKey(reg.contact.email);
    const now = new Date().toISOString();
    if (action === 'approve' || action === 'update') {
      const k = coefficientOf(body.coefficient);
      if (!k) throw httpError(422, `Коэффициент — число от ${COEFFICIENT_MIN} до ${COEFFICIENT_MAX}, например 1,15`);
      const errors = locationErrors(body);
      if (Object.keys(errors).length) throw httpError(422, 'Проверьте территорию компании', { errors });
      Object.assign(reg.company, { region: clean(body.region), locality: clean(body.locality), locationVerifiedAt: now, locationVerifiedBy: s.email });
      const wasApproved = reg.status === 'approved';
      Object.assign(reg, { status: 'approved', coefficient: k, decidedAt: wasApproved ? reg.decidedAt : now, decidedBy: wasApproved ? reg.decidedBy : s.email, updatedAt: now });
      await saveRegistration(reg);
      await setCompanyAccess(key, reg);
      if (!wasApproved) await sendAccessGranted(reg).catch(() => console.error('[mail] Не удалось отправить письмо об одобрении'));
    } else if (action === 'reject') {
      Object.assign(reg, { status: 'rejected', decidedAt: now, decidedBy: s.email, updatedAt: now });
      await saveRegistration(reg);
      const removedLast = await setCompanyAccess(key, reg);
      if (removedLast && !await staffOf(reg.contact.email)) await removePassword(reg.contact.email);
    } else throw httpError(422, 'Неизвестное действие');
    console.log(`[admin] ${action} ${reg.id}`);
    return { ok: true, registration: reg };
  },

  'POST orders': async ({ event, body, ip }) => {
    if (tooMany(ip, 'order', 5)) throw httpError(429, 'Слишком много заявок подряд — подождите минуту');
    const s = await sessionOf(event);
    if (bearer(event) && !s) throw httpError(401, 'Войдите заново');
    const partner = s?.role === 'partner' ? s : null;
    if (!partner && body.companyKey != null) throw httpError(401, 'Войдите заново');
    const registration = partner ? selectedCompany(partner, body.companyKey) : null;
    const errors = {};
    const items = Array.isArray(body.items) ? body.items.slice(0, 300).map(it => ({
      sku: clean(it?.sku).slice(0, 60), title: clean(it?.title).slice(0, 300), qty: Math.floor(Number(it?.qty)),
      retail: Number(it?.retail) > 0 ? Math.round(Number(it.retail)) : null,
      retailKind: ['МРЦ', 'РРЦ'].includes(it?.retailKind) ? it.retailKind : null
    })).filter(it => it.sku && it.qty >= 1 && it.qty <= 9999) : [];
    if (!items.length) errors.items = 'В заявке нет позиций';
    // Партнёр: организация и ИНН — из его одобренной заявки, не из формы.
    const company = partner ? { name: registration.company.name, inn: registration.company.inn,
      region: registration.company.region || '', locality: registration.company.locality || '', locationVerified: Boolean(registration.company.locationVerifiedAt) }
      : { name: clean(body.company).slice(0, 300), inn: clean(body.inn) };
    if (!partner && company.name.length < 2) errors.company = 'Укажите организацию';
    if (!partner && !isValidInn(company.inn)) errors.inn = 'Проверьте ИНН: 10 цифр для организации или 12 для ИП';
    const contact = { name: clean(body.name).slice(0, 200), phone: clean(body.phone).slice(0, 40), email: partner?.email || normalizeEmail(body.email) };
    if (contact.name.length < 2) errors.name = 'Укажите контактное лицо';
    if (!PHONE_RE.test(contact.phone)) errors.phone = 'Проверьте телефон';
    if (!isValidEmail(contact.email)) errors.email = 'Проверьте email';
    if (body.consent !== true) errors.consent = 'Нужно согласие на обработку данных';
    if (Object.keys(errors).length) throw httpError(422, Object.values(errors)[0], { errors });
    // Цены партнёра — только с сервера: закупочная стоимость × коэффициент организации.
    const k = registration?.coefficient || null;
    const { costs } = k ? await getCosts() : { costs: {} };
    for (const it of items) it.partnerPrice = k && Object.hasOwn(costs, it.sku) && costs[it.sku] ? Math.round(costs[it.sku] * k) : null;
    const total = items.reduce((sum, it) => sum + (it.partnerPrice ?? it.retail ?? 0) * it.qty, 0);
    const now = new Date();
    const order = {
      id: `AW-${now.toISOString().slice(2, 10).replace(/-/g, '')}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
      createdAt: now.toISOString(), status: 'new', partner: Boolean(partner), coefficient: k,
      ...(registration ? { companyKey: companyKey(registration) } : {}),
      company, contact, comment: clean(body.comment).slice(0, 1000),
      items, total, consent: { at: now.toISOString(), ip }
    };
    await saveOrder(order);
    console.log(`[order] ${order.id}: ${items.length} поз., партнёр: ${order.partner}`);
    const mailed = await notifyOrder(order).catch(() => { console.error('[mail] Не удалось отправить письмо о заказе'); return false; });
    return { httpStatus: 201, ok: true, id: order.id, total, partner: order.partner, mailed };
  },

  'POST admin/distribution/access': async ({ event }) => {
    const session = await requireRole(event, 'admin');
    if (!canViewDistribution(session.email)) throw httpError(403, 'Дашборд доступен владельцу платформы');
    return { ok: true, ...createDistributionGrant(session.grant) };
  },

  'GET admin/distribution/overview': async ({ event, query }) => {
    const session = await requireRole(event, 'admin');
    if (!canViewDistribution(session.email)) throw httpError(403, 'Дашборд доступен владельцу платформы');
    const [overview, b2b, budgetSettings] = await Promise.all([
      getOverview(query.version), distributionOrders(), getBudgetSettings()
    ]);
    return { ok: true, ...overview, ...b2b, budgetSettings };
  },
  'PUT admin/distribution/budget': async ({ event, body }) => {
    const session = await requireRole(event, 'admin');
    if (!canViewDistribution(session.email)) throw httpError(403, 'Дашборд доступен владельцу платформы');
    return { ok: true, budgetSettings: await saveBudgetSettings(body) };
  },

  'PUT distribution/overview': async ({ event, body }) => {
    await saveOverview(event, body);
    return { ok: true };
  },

  'GET distribution/orders': async ({ event }) => {
    const expiresAt = await verifyDistributionGrant(bearer(event));
    if (!expiresAt) throw httpError(401, 'Откройте дашборд из кабинета администратора');
    const { checkedAt, orders } = await distributionOrders();
    return { ok: true, expiresAt, checkedAt, orders };
  },

  'GET admin/orders': async ({ event }) => {
    const s = await requireRole(event, 'manager');
    const registrations = s.role === 'admin' ? [] : await listRegistrations();
    return { ok: true, orders: (await listOrders()).filter(o => canSeeOrder(s, o, registrations)).map(o => orderView(o, s)) };
  },

  'GET admin/orders/:id': async ({ event, param }) => {
    const s = await requireRole(event, 'manager');
    const order = await findOrder(param);
    if (!order || !canSeeOrder(s, order, s.role === 'admin' ? [] : await listRegistrations())) throw httpError(404, 'Заявка не найдена');
    return { ok: true, order: orderView(order, s) };
  },

  'POST admin/orders/:id': async ({ event, body, param }) => {
    const s = await requireRole(event, 'manager');
    if (!['new', 'work', 'done'].includes(body.status)) throw httpError(422, 'Неизвестный статус');
    const order = await findOrder(param);
    if (!order || !canSeeOrder(s, order, s.role === 'admin' ? [] : await listRegistrations())) throw httpError(404, 'Заявка не найдена');
    Object.assign(order, { status: body.status, statusBy: s.email, statusAt: new Date().toISOString() });
    await saveOrder(order);
    return { ok: true, order: orderView(order, s) };
  },

  'GET admin/costs': async ({ event }) => {
    await requireRole(event, 'admin');
    const { count, updatedAt, source, updatedBy } = await getCosts();
    return { ok: true, count, updatedAt, source, updatedBy };
  },

  'PUT admin/costs': async ({ event, body }) => {
    const s = await requireRole(event, 'admin');
    const input = body.costs && typeof body.costs === 'object' && !Array.isArray(body.costs) ? body.costs : null;
    if (!input) throw httpError(422, 'Нет данных о закупочной стоимости');
    const costs = Object.create(null);
    for (const [sku, v] of Object.entries(input)) {
      const n = Number(String(v).replace(/\s/g, '').replace(',', '.'));
      const key = clean(sku);
      if (key && key.length <= 60 && !['__proto__', 'constructor', 'prototype'].includes(key) && Number.isFinite(n) && n > 0 && n <= 1_000_000_000) costs[key] = Math.round(n * 100) / 100;
    }
    const count = Object.keys(costs).length;
    if (!count) throw httpError(422, 'В файле не найдено ни одной цены');
    const doc = { costs, count, updatedAt: new Date().toISOString(), updatedBy: s.email, source: clean(body.source).slice(0, 200) };
    await saveCosts(doc);
    console.log(`[admin] закупочная стоимость, ${count} позиций`);
    return { ok: true, count, updatedAt: doc.updatedAt };
  }
};

function matchRoute(method, route) {
  const card = route.match(/^admin\/registrations\/(\d{10}|\d{12})\/company-card$/);
  if (method === 'GET' && card) return { fn: routes['GET admin/registrations/:inn/company-card'], param: card[1] };
  if (routes[`${method} ${route}`]) return { fn: routes[`${method} ${route}`] };
  const m = route.match(/^admin\/registrations\/(\d{10}|\d{12})$/);
  if (m && routes[`${method} admin/registrations/:inn`]) return { fn: routes[`${method} admin/registrations/:inn`], param: m[1] };
  const o = route.match(/^admin\/orders\/(AW-\d{6}-[0-9A-F]{4})$/);
  if (o && routes[`${method} admin/orders/:id`]) return { fn: routes[`${method} admin/orders/:id`], param: o[1] };
  return null;
}

export async function handler(event) {
  if (event.requestContext?.apiGateway?.operationContext?.archiveRole === 'agent-response') {
    try { return await (await import('./archive-relay.mjs')).archiveAgentResponse(event); }
    catch { return { statusCode: 503, body: '' }; }
  }
  if (event.requestContext?.eventType) {
    try { return await (await import('./archive-relay.mjs')).archiveSocketEvent(event); }
    catch { return { statusCode: 503, body: '' }; }
  }
  const method = (event.httpMethod || 'GET').toUpperCase();
  const origin = event.headers?.origin || event.headers?.Origin || '';
  const path = (event.url || event.path || '').split('?')[0].replace(/\/+$/, '');
  const route = path.replace(/^.*?\/api\/?/, '');
  const query = event.queryStringParameters || {};
  const sourceIp = event.requestContext?.identity?.sourceIp;
  const ip = typeof sourceIp === 'string' && isIP(sourceIp) ? sourceIp : 'unknown';
  if (origin && !allowedOrigins().includes(origin)) return reply(403, { ok: false, error: 'Источник запроса запрещён' }, origin);

  if (method === 'OPTIONS') return reply(204, {}, origin);
  const match = matchRoute(method, route);
  if (!match) return reply(404, { ok: false, error: 'Не найдено' }, origin);

  try {
    let body = {};
    if (method === 'POST' || method === 'PUT') {
      const raw = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : event.body || '{}';
      const limit = route.startsWith('auth/') ? 4096 : ['register', 'distribution/overview'].includes(route) ? 2_000_000 : 250_000;
      if (Buffer.byteLength(raw) > limit) throw httpError(413, 'Слишком большой запрос');
      try { body = JSON.parse(raw || '{}'); } catch { throw httpError(400, 'Некорректный запрос'); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw httpError(400, 'Некорректный запрос');
    }
    const result = await match.fn({ event, query, body, ip, param: match.param });
    const { httpStatus = 200, ...rest } = result;
    return reply(httpStatus, rest, origin);
  } catch (e) {
    if (e.status) return reply(e.status, { ok: false, error: e.message, ...(e.extra || {}) }, origin);
    const status = e.code === 'config' ? 503 : 502;
    console.error('[api]', method, match.param ? 'protected resource' : route, status);
    return reply(status, { ok: false, error: e.code === 'config' ? e.message : 'Сервис временно недоступен, попробуйте позже' }, origin);
  }
}
