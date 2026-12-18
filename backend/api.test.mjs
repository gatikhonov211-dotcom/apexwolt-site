// Тесты API регистрации: node --test backend/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.REG_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'apx-reg-'));
process.env.DADATA_MOCK = '1';
process.env.MAIL_MOCK = '1';
process.env.AUTH_SECRET = 'test-secret-'.padEnd(48, 'x');
process.env.MANAGER_EMAILS = 'manager1@example.com, manager2@example.com';
process.env.ADMIN_EMAILS = 'manager1@example.com, manager2@example.com';
delete process.env.S3_BUCKET;
const { isValidInn } = await import('./inn.mjs');
const { mapParty, findPartyByInn } = await import('./dadata.mjs');
const { handler } = await import('./api.mjs');

const call = (method, p, { query, body, origin = 'http://localhost:4180', token, ip = '192.0.2.1' } = {}) =>
  handler({ httpMethod: method, path: p, requestContext: { identity: { sourceIp: ip } }, queryStringParameters: query, body: body && JSON.stringify(body), headers: { origin, ...(token ? { authorization: `Bearer ${token}` } : {}) } })
    .then(r => ({ ...r, json: r.body ? JSON.parse(r.body) : null }));

const location = { region: 'Иркутская область', locality: 'г Братск', locationConfirmed: true };

test('ИНН: контрольные цифры', () => {
  assert.equal(isValidInn('3817050540'), true);   // ООО «Гранит»
  assert.equal(isValidInn('7707083893'), true);   // ПАО Сбербанк
  assert.equal(isValidInn('3817050541'), false);
  assert.equal(isValidInn('500100732259'), true); // ИП, 12 цифр
  assert.equal(isValidInn('12345'), false);
});

test('DaData: ответ превращается в карточку компании', async () => {
  const sample = { value: 'ООО "ТЕСТ"', data: { inn: '7707083893', kpp: '773601001', ogrn: '1027700132195', type: 'LEGAL',
    name: { short_with_opf: 'ООО "ТЕСТ"', full_with_opf: 'ОБЩЕСТВО С ОГРАНИЧЕННОЙ ОТВЕТСТВЕННОСТЬЮ "ТЕСТ"' },
    address: { value: 'г Москва', unrestricted_value: '117312, г Москва', data: { region_with_type: 'г Москва', city_with_type: 'г Москва' } }, state: { status: 'LIQUIDATED' } } };
  const c = mapParty(sample);
  assert.equal(c.name, 'ООО "ТЕСТ"');
  assert.equal(c.address, '117312, г Москва');
  assert.equal(c.region, 'г Москва');
  assert.equal(c.locality, 'г Москва');
  assert.equal(mapParty({ data: { address: { data: { city_with_type: 'г Братск', settlement_with_type: 'п Тестовый' } } } }).locality, 'п Тестовый');
  assert.equal(mapParty({}).locality, '');
  assert.equal(c.active, false);
  assert.equal(c.statusText, 'ликвидирована');
  const fakeFetch = async (url, opts) => {
    assert.match(opts.headers.Authorization, /^Token /);
    assert.deepEqual(JSON.parse(opts.body), { query: '7707083893', count: 1 });
    return { ok: true, status: 200, json: async () => ({ suggestions: [sample] }) };
  };
  assert.equal((await findPartyByInn('7707083893', 'secret', fakeFetch)).inn, '7707083893');
  await assert.rejects(findPartyByInn('7707083893', 'bad', async () => ({ ok: false, status: 403 })), /токен/);
});

test('GET /api/company: найдено, не найдено, неверный ИНН, CORS', async () => {
  const ok = await call('GET', '/api/company', { query: { inn: '3817050540' } });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json.company.kpp, '381701001');
  assert.equal(ok.headers['Access-Control-Allow-Origin'], 'http://localhost:4180');
  assert.equal((await call('GET', '/api/company', { query: { inn: '7707083893' } })).statusCode, 404);
  assert.equal((await call('GET', '/api/company', { query: { inn: '123' } })).statusCode, 400);
  const foreign = await call('GET', '/api/company', { query: { inn: '3817050540' }, origin: 'https://evil.example' });
  assert.equal(foreign.statusCode, 403);
  assert.equal(foreign.headers['Access-Control-Allow-Origin'], undefined);
  assert.equal(ok.headers['X-Content-Type-Options'], 'nosniff');
  assert.equal(ok.headers['Cache-Control'], 'no-store');
});

test('POST /api/register: проверка полей, сохранение, повтор', async () => {
  const bad = await call('POST', '/api/register', { body: { inn: '1', email: 'x' } });
  assert.equal(bad.statusCode, 422);
  assert.ok(bad.json.errors.inn && bad.json.errors.email && bad.json.errors.consent);
  const body = { inn: '3817050540', companyName: 'ООО «ГРАНИТ»', contactName: 'Иван Петров', email: 'Buyer@Example.ru', phone: '+7 900 000-00-00', ...location, consent: true };
  const ok = await call('POST', '/api/register', { body });
  assert.equal(ok.statusCode, 201);
  assert.match(ok.json.id, /^REG-[0-9A-F]{6}$/);
  assert.equal(ok.json.status, 'pending');
  const saved = JSON.parse(fs.readFileSync(path.join(process.env.REG_DATA_DIR, 'kv', 'registrations', '3817050540.json'), 'utf8'));
  assert.equal(saved.status, 'pending');
  assert.equal(saved.contact.email, 'buyer@example.ru');
  assert.equal(saved.coefficient, null);
  assert.equal(saved.company.locality, location.locality);
  assert.equal(saved.company.region, location.region);
  assert.ok(saved.company.locationConfirmedAt);
  assert.equal(saved.company.locationVerifiedAt, undefined);
  assert.equal((await call('POST', '/api/register', { body })).statusCode, 409);
});

test('Заявка: письмо менеджерам и подтверждение клиенту', async () => {
  const outbox = path.join(process.env.REG_DATA_DIR, 'outbox');
  const before = fs.existsSync(outbox) ? fs.readdirSync(outbox).length : 0;
  const r = await call('POST', '/api/register', { body: {
    inn: '7707083893', companyName: 'ПАО Сбербанк <test>', contactName: 'Тест Тестов', email: 'client@example.com',
    phone: '+7 900 000-00-00', ...location, consent: true } });
  assert.equal(r.statusCode, 201);
  const mails = fs.readdirSync(outbox).slice(before).map(f => fs.readFileSync(path.join(outbox, f), 'utf8'));
  assert.equal(mails.length, 2);
  const toManager = mails.find(m => /manager1@example\.com, manager2@example\.com/.test(m));
  const toClient = mails.find(m => /^To: client@example\.com/m.test(m));
  assert.ok(toManager, 'письмо менеджерам');
  assert.ok(toClient, 'подтверждение клиенту');
  assert.match(toManager, /Reply-To: client@example\.com/);
  assert.match(toManager, /&lt;test&gt;/); // HTML экранируется
});

const { issueCode, signToken } = await import('./auth.mjs');
const login = async email => {
  const { remove } = await import('./kv.mjs');
  const { emailKey } = await import('./auth.mjs');
  await remove('codes/' + emailKey(email) + '.json'); // Изолированные тестовые ящики.
  const { code } = await issueCode(email);
  const r = await call('POST', '/api/auth/verify', { body: { email, code } });
  return r;
};

test('Вход: код только менеджеру и одобренному партнёру, неверный код, подделанный токен', async () => {
  const outbox = path.join(process.env.REG_DATA_DIR, 'outbox');
  const before = fs.readdirSync(outbox).length;
  const stranger = await call('POST', '/api/auth/request', { body: { email: 'nobody@example.com' } });
  assert.equal(stranger.statusCode, 200);
  assert.equal(fs.readdirSync(outbox).length, before, 'незнакомцу письмо не уходит');
  const mgr = await call('POST', '/api/auth/request', { body: { email: 'Manager1@example.com' } });
  assert.equal(mgr.statusCode, 200);
  assert.equal(fs.readdirSync(outbox).length, before + 1, 'менеджеру уходит код');
  const repeated = await call('POST', '/api/auth/request', { body: { email: 'manager1@example.com' } });
  assert.deepEqual(repeated.json, stranger.json, 'одинаковый ответ для существующего и неизвестного адреса');
  assert.equal(fs.readdirSync(outbox).length, before + 1, 'повторное письмо в течение минуты не отправляется');
  assert.equal((await call('POST', '/api/auth/verify', { body: { email: 'manager1@example.com', code: '000000' } })).statusCode, 401);
  const ok = await login('manager1@example.com');
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json.user.role, 'admin');
  assert.equal((await call('GET', '/api/me', { token: ok.json.token })).json.user.email, 'manager1@example.com');
  const forged = ok.json.token.replace(/.$/, c => (c === 'A' ? 'B' : 'A'));
  assert.equal((await call('GET', '/api/me', { token: forged })).statusCode, 401);
  assert.equal((await call('GET', '/api/admin/registrations')).statusCode, 401);
  // самозванец с чужой подписью не становится менеджером
  assert.equal((await call('GET', '/api/admin/registrations', { token: signToken({ sub: 'nobody@example.com', role: 'manager' }) })).statusCode, 401);
});

test('Менеджер одобряет заявку, партнёр входит и видит цены = закупка × коэффициент', async () => {
  const manager = (await login('manager2@example.com')).json.token;
  const list = await call('GET', '/api/admin/registrations', { token: manager });
  assert.equal(list.statusCode, 200);
  assert.ok(list.json.registrations.some(r => r.company.inn === '3817050540'));

  // до одобрения партнёру код не уходит и войти нельзя
  assert.equal((await login('buyer@example.ru')).statusCode, 403);

  assert.equal((await call('POST', '/api/admin/registrations/3817050540', { token: manager, body: { action: 'approve', ...location, coefficient: '9' } })).statusCode, 422);
  const approved = await call('POST', '/api/admin/registrations/3817050540', { token: manager, body: { action: 'approve', ...location, coefficient: '1,15' } });
  assert.equal(approved.statusCode, 200);
  assert.equal(approved.json.registration.status, 'approved');
  assert.equal(approved.json.registration.coefficient, 1.15);
  assert.ok(approved.json.registration.company.locationVerifiedAt);
  assert.equal(approved.json.registration.company.locationVerifiedBy, 'manager2@example.com');

  assert.equal((await call('PUT', '/api/admin/costs', { token: manager, body: { costs: { '7/14/04': '3118,75', '9/01/02': 1496, bad: 'x' }, source: 'Матрица.xlsx' } })).json.count, 2);

  const partner = await login('buyer@example.ru');
  assert.equal(partner.statusCode, 200);
  assert.equal(partner.json.user.role, 'partner');
  assert.equal(partner.json.user.company.inn, '3817050540');
  const prices = await call('GET', '/api/prices', { token: partner.json.token });
  assert.deepEqual(prices.json.prices, { '7/14/04': Math.round(3118.75 * 1.15), '9/01/02': Math.round(1496 * 1.15) });
  assert.equal(prices.json.coefficient, undefined, 'коэффициент партнёру не отдаётся');
  assert.equal(prices.json.costs, undefined, 'закупочная стоимость партнёру не отдаётся');
  assert.equal((await call('GET', '/api/admin/costs', { token: partner.json.token })).statusCode, 403);
  assert.equal((await call('GET', '/api/prices', { token: manager })).statusCode, 403);

  // пароль: задать после входа по коду, войти по паролю, неверный пароль
  assert.equal(partner.json.user.hasPassword, false);
  const pw = (email, password) => call('POST', '/api/auth/login', { body: { email, password } });
  assert.equal((await pw('buyer@example.ru', 'Secret-pass-1')).statusCode, 401, 'пароль ещё не задан');
  assert.equal((await call('POST', '/api/auth/password', { body: { password: 'Secret-pass-1' } })).statusCode, 401, 'без входа нельзя');
  assert.equal((await call('POST', '/api/auth/password', { token: partner.json.token, body: { password: '1234567' } })).statusCode, 422);
  assert.equal((await call('POST', '/api/auth/password', { token: partner.json.token, body: { password: '12345678' } })).statusCode, 422, 'только цифры');
  const set = await call('POST', '/api/auth/password', { token: partner.json.token, body: { password: 'Secret-pass-1' } });
  assert.equal(set.statusCode, 200);
  assert.equal(set.json.user.hasPassword, true);
  assert.equal((await call('GET', '/api/me', { token: partner.json.token })).statusCode, 401, 'смена пароля отзывает прежний токен');
  const byPw = await pw('Buyer@Example.ru', 'Secret-pass-1');
  assert.equal(byPw.statusCode, 200);
  assert.equal(byPw.json.user.role, 'partner');
  assert.equal(byPw.json.user.hasPassword, true);
  assert.equal((await call('GET', '/api/prices', { token: byPw.json.token })).statusCode, 200);
  assert.equal((await call('POST', '/api/auth/password', { token: byPw.json.token, body: { password: 'Changed-pass-1' } })).statusCode, 403, 'смена пароля требует свежего почтового кода');
  const wrong = await pw('buyer@example.ru', 'Secret-pass-2');
  assert.equal(wrong.statusCode, 401);
  assert.equal(wrong.json.error, (await pw('nobody@example.com', 'Secret-pass-1')).json.error, 'одинаковый ответ для чужого адреса');
  for (let i = 0; i < 9; i++) await pw('buyer@example.ru', 'Secret-pass-2');
  assert.match((await pw('buyer@example.ru', 'Secret-pass-1')).json.error, /подождите/, 'после 10 ошибок — пауза даже для верного пароля');
  const fresh = await login('buyer@example.ru');
  assert.equal(fresh.statusCode, 200, 'вход по коду работает и во время паузы');

  // менеджер тоже может задать пароль
  const managerWithPassword = (await call('POST', '/api/auth/password', { token: manager, body: { password: 'Manager-pass-1' } })).json.token;
  assert.equal((await pw('manager2@example.com', 'Manager-pass-1')).json.user.role, 'admin');

  // отклонение закрывает доступ уже выданному токену и удаляет пароль
  await call('POST', '/api/admin/registrations/3817050540', { token: managerWithPassword, body: { action: 'reject' } });
  assert.equal((await call('GET', '/api/prices', { token: partner.json.token })).statusCode, 401);
  assert.equal((await pw('buyer@example.ru', 'Secret-pass-1')).statusCode, 401);
});

test('Заявка на товары: гость, партнёр (цены считает сервер), список и статус у менеджера', async () => {
  const outbox = path.join(process.env.REG_DATA_DIR, 'outbox');
  const manager = (await login('manager1@example.com')).json.token;
  const form = { name: 'Иван Петров', phone: '+7 900 000-00-00', email: 'buyer@example.ru', ...location, consent: true };
  const items = [{ sku: '7/14/04', title: 'ДА-16,8-45', qty: 2, retail: 5190, retailKind: 'РРЦ' }, { sku: 'X-1', title: 'Без закупки', qty: 1, retail: 1000, retailKind: 'МРЦ' }];

  assert.equal((await call('POST', '/api/orders', { body: { ...form, items, company: 'ООО Гость', inn: '123' } })).statusCode, 422, 'неверный ИНН');
  assert.equal((await call('POST', '/api/orders', { body: { ...form, items, company: 'ООО Гость', inn: '7707083893', consent: false } })).statusCode, 422, 'без согласия');
  const before = fs.readdirSync(outbox).length;
  const guest = await call('POST', '/api/orders', { body: { ...form, items, company: 'ООО Гость', inn: '7707083893' } });
  assert.equal(guest.statusCode, 201);
  assert.match(guest.json.id, /^AW-\d{6}-[0-9A-F]{4}$/);
  assert.equal(guest.json.total, 5190 * 2 + 1000);
  assert.equal(fs.readdirSync(outbox).length, before + 2, 'письмо менеджерам и подтверждение клиенту');

  // партнёр: снова одобрен, цена из закупки × коэффициент, организация — из кабинета, а не из формы
  await call('POST', '/api/admin/registrations/3817050540', { token: manager, body: { action: 'approve', ...location, coefficient: '1,2' } });
  const partner = (await login('buyer@example.ru')).json.token;
  const p = await call('POST', '/api/orders', { token: partner, body: { ...form, email: 'other@example.test', items: [{ ...items[0], retail: 1 }, items[1]], company: 'Подмена', inn: '7707083893' } });
  assert.equal(p.statusCode, 201);
  assert.equal(p.json.partner, true);
  assert.equal(p.json.total, Math.round(3118.75 * 1.2) * 2 + 1000, 'цена партнёра с сервера, без закупки — по МРЦ/РРЦ');

  assert.equal((await call('GET', '/api/admin/orders', { token: partner })).statusCode, 403);
  const list = await call('GET', '/api/admin/orders', { token: manager });
  assert.equal(list.statusCode, 200);
  const mine = list.json.orders.find(o => o.id === p.json.id);
  assert.equal(mine.company.inn, '3817050540');
  assert.equal(mine.contact.email, form.email, 'персональные цены отправляются на подтверждённый адрес');
  const related = fs.readdirSync(outbox).map(file => fs.readFileSync(path.join(outbox, file), 'utf8')).filter(mail => mail.includes(p.json.id));
  assert.ok(related.some(mail => /^To: buyer@example.ru$/m.test(mail.replaceAll('\r', ''))));
  assert.ok(!related.some(mail => mail.includes('other@example.test')));
  assert.equal(mine.company.locality, location.locality);
  assert.equal(mine.company.locationVerified, true);
  assert.equal(mine.consent, undefined);
  const st = await call('POST', `/api/admin/orders/${p.json.id}`, { token: manager, body: { status: 'work' } });
  assert.equal(st.json.order.status, 'work');
  assert.equal((await call('POST', `/api/admin/orders/${p.json.id}`, { token: manager, body: { status: 'x' } })).statusCode, 422);
});

test('Фактическая территория: обязательна, проверяется менеджером; старые записи сохраняют доступ', async () => {
  const b = { inn: '500100732259', companyName: 'ИП Тест', contactName: 'Тест Покупатель', email: 'locality@example.test', phone: '+7 900 000-00-00', consent: true, ...location };
  for (const patch of [{ region: '' }, { locality: '' }, { locationConfirmed: false }, { region: 'x'.repeat(121) }, { locality: 'x'.repeat(161) }]) {
    assert.equal((await call('POST', '/api/register', { ip: '192.0.2.2', body: { ...b, ...patch } })).statusCode, 422);
  }
  assert.equal((await call('POST', '/api/register', { ip: '192.0.2.2', body: b })).statusCode, 201);
  const manager = (await login('manager1@example.com')).json.token;
  const url = '/api/admin/registrations/500100732259';
  assert.equal((await call('POST', url, { body: { action: 'approve', coefficient: 1.2, ...location } })).statusCode, 401);
  assert.equal((await call('POST', url, { token: manager, body: { action: 'approve', coefficient: 1.2 } })).statusCode, 422);
  assert.equal((await call('POST', url, { token: manager, body: { action: 'approve', coefficient: 1.2, ...location, locationConfirmed: false } })).statusCode, 422);
  const changed = { region: 'Красноярский край', locality: 'г Красноярск', locationConfirmed: true };
  assert.equal((await call('POST', url, { token: manager, body: { action: 'approve', coefficient: 1.2, ...changed } })).statusCode, 200);
  const partner = (await login('locality@example.test')).json.token;
  const me = await call('GET', '/api/me', { token: partner });
  assert.equal(me.json.user.company.locality, changed.locality);
  assert.equal(me.json.user.company.locationVerified, true);
  assert.equal((await call('POST', url, { token: partner, body: { action: 'update', coefficient: 1.2, ...location } })).statusCode, 403);
  assert.equal((await call('POST', url, { token: manager, body: { action: 'update', coefficient: 1.2, ...location } })).json.registration.company.locality, location.locality);
  const { getRegistration, saveRegistration } = await import('./store.mjs');
  const reg = await getRegistration(b.inn);
  for (const key of ['region', 'locality', 'locationVerifiedAt', 'locationVerifiedBy']) delete reg.company[key];
  await saveRegistration(reg);
  const legacy = await call('GET', '/api/me', { token: partner });
  assert.equal(legacy.statusCode, 200);
  assert.equal(legacy.json.user.company.locality, '');
  assert.equal(legacy.json.user.company.locationVerified, false);
});

test('Территориальные права: изоляция списков, прямые запросы, запрет изменения цен и ролей, отзыв доступа', async () => {
  const { saveRegistration, saveOrder, getRegistration } = await import('./store.mjs');
  const admin = (await login('manager1@example.com')).json.token;
  const brat = { region: 'Иркутская область', locality: 'г Братск' };
  const irk = { region: 'Иркутская область', locality: 'г Иркутск' };
  const otherRegion = { region: 'Тестовая область', locality: 'г Братск' };
  const reg = await getRegistration('3817050540');
  await saveRegistration({ ...reg, company: { ...reg.company, ...brat, locationVerifiedAt: new Date().toISOString() } });
  const sample = (await call('GET', '/api/admin/orders', { token: admin })).json.orders[0];
  const fixture = async (inn, loc, verified, id) => {
    await saveRegistration({ ...reg, id: 'REG-'+inn, company: { ...reg.company, inn, ...loc, locationVerifiedAt: verified ? new Date().toISOString() : null } });
    await saveOrder({ ...sample, id, company: { name: 'Компания тест', inn }, coefficient: 1.8, createdAt: new Date().toISOString(), status: 'new' });
  };
  await fixture('1111111111', brat, true, 'AW-261207-A001');
  await fixture('2222222222', irk, true, 'AW-261207-A002');
  await fixture('3333333333', otherRegion, true, 'AW-261207-A003');
  await fixture('4444444444', brat, false, 'AW-261207-A004');
  await saveOrder({ ...sample, id: 'AW-261207-A005', company: { name: 'Неизвестная', inn: '5555555555', ...brat, locationVerified: true }, createdAt: new Date().toISOString() });
  const grant = (email, territories, active=true) => call('POST', '/api/admin/managers', { token: admin, body: { email, name: 'Тест менеджер', territories, active } });
  assert.equal((await grant('territory@example.test', [brat])).statusCode, 200);
  assert.equal((await grant('empty@example.test', [])).statusCode, 200);
  const mgr = (await login('territory@example.test')).json;
  assert.equal(mgr.user.role, 'manager');
  const token = mgr.token;
  const orders = (await call('GET', '/api/admin/orders', { token })).json.orders;
  assert.ok(orders.some(o=>o.id==='AW-261207-A001'));
  for (const id of ['AW-261207-A002','AW-261207-A003','AW-261207-A004','AW-261207-A005']) assert.ok(!orders.some(o=>o.id===id));
  assert.ok(orders.every(o=>o.coefficient === undefined));
  const regs = (await call('GET', '/api/admin/registrations', { token })).json.registrations;
  assert.ok(regs.length);
  assert.ok(regs.every(r=>r.company.locality===brat.locality && r.company.region===brat.region && r.coefficient===undefined && r.consent===undefined));
  assert.equal((await call('GET', '/api/admin/orders/AW-261207-A001', { token })).statusCode, 200);
  assert.equal((await call('GET', '/api/admin/orders/AW-261207-A002', { token })).statusCode, 404);
  assert.equal((await call('GET', '/api/admin/orders/AW-261207-A001')).statusCode, 401);
  assert.equal((await call('POST', '/api/admin/orders/AW-261207-A001', { token, body:{status:'work'} })).statusCode, 200);
  assert.equal((await call('POST', '/api/admin/orders/AW-261207-A002', { token, body:{status:'work'} })).statusCode, 404);
  assert.equal((await call('GET', '/api/admin/costs', { token })).statusCode, 403);
  assert.equal((await call('PUT', '/api/admin/costs', { token, body:{costs:{x:1}} })).statusCode, 403);
  assert.equal((await call('GET', '/api/admin/managers', { token })).statusCode, 403);
  assert.equal((await call('POST', '/api/admin/managers', { token, body:{email:'territory@example.test',active:true,territories:[irk]} })).statusCode, 403);
  assert.equal((await call('POST', '/api/admin/registrations/3817050540', { token, body:{action:'update',coefficient:1,...location} })).statusCode, 403);
  // Даже подписанный токен без записи о сессии не получает доступа.
  const fakeAdmin = signToken({sub:'territory@example.test',role:'admin',sid:'untracked'});
  assert.equal((await call('GET', '/api/admin/managers', {token:fakeAdmin})).statusCode, 401);
  const empty = (await login('empty@example.test')).json.token;
  assert.equal((await call('GET', '/api/admin/orders', {token:empty})).json.orders.length, 0);
  assert.equal((await call('GET', '/api/admin/registrations', {token:empty})).json.registrations.length, 0);
  // Изменение назначений немедленно влияет на уже выданный токен.
  await grant('territory@example.test', [irk]);
  const changed = (await call('GET', '/api/admin/orders', {token})).json.orders;
  assert.ok(changed.some(o=>o.id==='AW-261207-A002'));
  assert.ok(!changed.some(o=>o.id==='AW-261207-A001'));
  await grant('territory@example.test', [brat, irk]);
  const both = (await call('GET', '/api/admin/orders', {token})).json.orders;
  assert.ok(both.some(o=>o.id==='AW-261207-A001') && both.some(o=>o.id==='AW-261207-A002'));
  await grant('territory@example.test', [brat], false);
  assert.equal((await call('GET', '/api/admin/orders', {token})).statusCode, 401);
  assert.equal((await login('territory@example.test')).statusCode, 403);
  await grant('territory@example.test', [brat]);
  assert.equal((await call('GET', '/api/admin/orders', { token })).statusCode, 401, 'повторное включение не восстанавливает старую сессию');
  // Управляющий аккаунт нельзя понизить или отключить через форму менеджеров.
  assert.equal((await grant('manager1@example.com', [], false)).statusCode, 422);
  assert.ok((await call('GET', '/api/admin/orders', {token:admin})).json.orders.some(o=>o.id==='AW-261207-A004'));
  const staff = await call('GET','/api/admin/managers',{token:admin});
  assert.equal(staff.statusCode,200);
  assert.ok(staff.json.territories.some(t=>t.locality===brat.locality));
});

test('Почтовый код расходуется один раз, выход отзывает сессию на сервере', async () => {
  const email = 'security-admin@example.test';
  process.env.ADMIN_EMAILS += ',' + email;
  const { code } = await issueCode(email);
  const requests = await Promise.all(Array.from({ length: 3 }, () =>
    call('POST', '/api/auth/verify', { body: { email, code } })));
  assert.deepEqual(requests.map(r => r.statusCode).sort(), [200, 401, 401]);
  const signedIn = requests.find(r => r.statusCode === 200).json;
  assert.ok(signedIn.expiresAt - Date.now() <= 4 * 3600_000);
  const token = signedIn.token;
  assert.equal((await call('GET', '/api/me', { token })).statusCode, 200);
  assert.equal((await call('POST', '/api/auth/logout', { token, body: {} })).statusCode, 200);
  assert.equal((await call('GET', '/api/me', { token })).statusCode, 401);
  assert.equal((await call('POST', '/api/orders', { token, body: {} })).statusCode, 401);
});

test('Облако: условная запись учитывает параллельные проверки одного кода', async () => {
  const prior = globalThis.fetch;
  const { checkCode } = await import('./auth.mjs');
  let object = null, revision = 0, conflicts = 0;
  const etag = () => '"version-' + revision + '"';
  process.env.S3_BUCKET = 'mock-security-tests';
  process.env.YC_IAM_TOKEN = 'mock-token';
  globalThis.fetch = async (url, request) => {
    assert.match(url, /^https:\/\/storage\.yandexcloud\.net\/mock-security-tests\/codes\//);
    if (request.method === 'GET') return object === null
      ? new Response(null, { status: 404 })
      : new Response(object, { headers: { ETag: etag() } });
    assert.equal(request.method, 'PUT');
    const allowed = object === null ? request.headers['If-None-Match'] === '*' : request.headers['If-Match'] === etag();
    if (!allowed) {
      conflicts += 1;
      return new Response(null, { status: 412 });
    }
    revision += 1;
    object = request.body;
    return new Response(null, { status: 200 });
  };
  try {
    const localOrigin = { origin: 'https://b2b.apexwoltshop.ru' };
    assert.equal((await call('GET', '/api/health', localOrigin)).json.features.companyCard, false);
    const email = 's3-parallel@example.test';
    const issued = await Promise.all([issueCode(email), issueCode(email)]);
    const { code } = issued.find(r => r.code);
    assert.equal(issued.filter(r => r.code).length, 1);
    const verified = await Promise.all([checkCode(email, code), checkCode(email, code)]);
    assert.equal(verified.filter(r => r === true).length, 1);
    assert.ok(conflicts >= 2);
  } finally {
    globalThis.fetch = prior;
    delete process.env.S3_BUCKET;
    delete process.env.YC_IAM_TOKEN;
  }
});

test('Дистрибуция доступна только выбранному администратору и закрывается при отзыве сеанса', async () => {
  process.env.DISTRIBUTION_ADMIN_EMAIL = 'manager1@example.com';
  const { createSession, revokeSession, verifyToken } = await import('./auth.mjs');
  const { saveManager } = await import('./access.mjs');
  const { saveOrder } = await import('./store.mjs');
  const path = '/api/admin/distribution/access';
  const ordersPath = '/api/distribution/orders';
  const overviewPath = '/api/admin/distribution/overview';
  const admin = await createSession('manager1@example.com', 'admin', 'email');
  const managerEmail = 'distribution-manager@example.test';
  await saveManager({ email: managerEmail, active: true, territories: [] });
  const manager = await createSession(managerEmail, 'manager', 'email');
  const otherAdmin = await createSession('manager2@example.com', 'admin', 'email');
  assert.equal((await call('GET', '/api/me', { token: otherAdmin.token })).json.user.distributionAccess, false);
  assert.equal((await call('POST', path, { token: otherAdmin.token })).statusCode, 403);
  assert.equal((await call('POST', path)).statusCode, 401);
  assert.equal((await call('POST', path, { token: manager.token })).statusCode, 403);
  assert.equal((await call('GET', ordersPath, { token: admin.token })).statusCode, 401);
  const id = 'AW-210101-EEEE';
  await saveOrder({ id, createdAt: new Date().toISOString(), status: 'new', items: [{ qty: 3 }], total: 6000, contact: { email: 'not-in-read-model@example.test' } });
  const granted = await call('POST', path, { token: admin.token });
  assert.equal(granted.statusCode, 200);
  const token = granted.json.access;
  const data = await call('GET', ordersPath, { token });
  const row = data.json.orders.find(order => order.id === id);
  assert.deepEqual(row && [row.quantity, row.total], [3, 6000]);
  assert.equal(row?.contact, undefined);
  assert.equal((await call('GET', overviewPath)).statusCode, 401);
  assert.equal((await call('GET', overviewPath, { token: manager.token })).statusCode, 403);
  assert.equal((await call('GET', overviewPath, { token: otherAdmin.token })).statusCode, 403);
  assert.equal((await call('GET', overviewPath, { token })).statusCode, 401);
  const overview = await call('GET', overviewPath, { token: admin.token });
  assert.equal(overview.statusCode, 200);
  assert.equal(overview.json.version, null);
  assert.ok(overview.json.orders.some(order => order.id === id));
  const budgetPath = '/api/admin/distribution/budget';
  const patch = { revision: 0, asOf: 46372, values: { opening: 500000, delay: 30 },
    months: { 46357: { sales: 1000000, receipts: null } }, days: { 46373: { payout: 15000 } } };
  for (const [sessionToken, status] of [[undefined, 401], [manager.token, 403], [otherAdmin.token, 403], [token, 401]]) {
    assert.equal((await call('PUT', budgetPath, { token: sessionToken, body: patch })).statusCode, status);
  }
  const put = body => call('PUT', budgetPath, { token: admin.token, body });
  assert.equal((await put({ ...patch, days: { 46373: { paid: 15000 } } })).statusCode, 422);
  const saved = await put(patch);
  assert.equal(saved.statusCode, 200);
  assert.equal(saved.json.budgetSettings.revision, 1);
  assert.equal((await put(patch)).statusCode, 409);
  assert.equal((await put({ revision: 1, asOf: 46373, months: { 46357: { delay: 21 } } })).statusCode, 200);
  const reloaded = await call('GET', overviewPath, { token: admin.token });
  assert.equal(reloaded.json.budgetSettings.openingAsOf, 46372);
  assert.deepEqual(reloaded.json.budgetSettings.months['46357'], { sales: 1000000, receipts: null, delay: 21 });
  assert.equal(reloaded.json.budgetSettings.days['46373'].payout, 15000);
  assert.equal((await call('GET', '/api/admin/orders', { token })).statusCode, 401);
  await revokeSession(verifyToken(admin.token));
  assert.equal((await call('GET', ordersPath, { token })).statusCode, 401);
});

test('Одна почта, несколько ИНН: одобрение, изоляция цен, заявок и отзыв доступа', async () => {
  const { putJson } = await import('./kv.mjs');
  const { emailKey, createSession } = await import('./auth.mjs');
  const { getRegistration, saveCosts } = await import('./store.mjs');
  const email = 'multiple@example.test';
  const ip = '192.0.2.125';
  const admin = (await createSession('manager1@example.com', 'admin', 'email')).token;
  const first = '9000000014', second = '7736207543';
  const register = (inn, token) => call('POST', '/api/register', { token, ip, body: {
    inn, companyName: 'Компания ' + inn, ...location, consent: true, contactName: 'Покупатель',
    phone: '+7 900 000-00-00', email: token ? 'changed@example.test' : email.toUpperCase()
  } });
  const decide = (inn, action, coefficient) => call('POST', '/api/admin/registrations/' + inn, {
    token: admin, ip, body: { action, coefficient, ...location }
  });
  assert.equal((await register(first)).statusCode, 201);
  assert.equal((await decide(first, 'approve', 1.1)).statusCode, 200);
  await putJson('users/' + emailKey(email) + '.json', { email, role: 'partner', inn: first });
  const initial = (await createSession(email, 'partner', 'email')).token;
  const password = crypto.randomUUID();
  const token = (await call('POST', '/api/auth/password', { ip, token: initial, body: { password } })).json.token;
  const me = async () => (await call('GET', '/api/me', { token, ip })).json.user;
  assert.equal((await me()).company.inn, first);
  const concurrent = await Promise.all([register(second, token), register(second, token)]);
  assert.deepEqual(concurrent.map(r => r.statusCode).sort(), [201, 409]);
  assert.equal((await register(second, token)).statusCode, 409);
  assert.equal((await getRegistration(second)).contact.email, email);
  assert.deepEqual((await me()).applications.map(c => c.inn), [second]);
  assert.deepEqual((await me()).companies.map(c => c.inn), [first]);
  assert.equal((await decide(second, 'approve', 1.4)).statusCode, 200);
  const user = await me();
  assert.equal(user.applications.length, 0);
  const [a, b] = user.companies;
  assert.deepEqual(user.companies.map(c => c.inn), [first, second]);
  assert.equal(b.coefficient, undefined);
  await saveCosts({ costs: { DEMO: 100 } });
  const prices = companyKey => call('GET', '/api/prices', { ip, token, query: { companyKey } });
  assert.equal((await prices(a.key)).json.prices.DEMO, 110);
  assert.equal((await prices(b.key)).json.prices.DEMO, 140);
  assert.equal((await prices()).statusCode, 403);
  const order = companyKey => call('POST', '/api/orders', { ip, token, body: {
    companyKey, inn:first, items:[{sku:'DEMO', title:'Демо', qty:2}], name:'Покупатель',
    phone:'+7 900 000-00-00', consent:true
  } });
  assert.equal((await order('foreign-key')).statusCode, 403);
  assert.equal((await order()).statusCode, 403);
  const created = await order(b.key);
  assert.equal(created.json.total, 280);
  const history = companyKey => call('GET', '/api/account/orders', { ip, token, query: { companyKey } });
  assert.equal((await history(a.key)).json.orders.length, 0);
  assert.deepEqual((await history(b.key)).json.orders.map(o => o.id), [created.json.id]);
  const outsider = (await createSession('buyer@example.ru', 'partner', 'email')).token;
  for (const route of ['/api/account/orders', '/api/prices']) {
    assert.equal((await call('GET', route, { ip, token: outsider, query: {companyKey:b.key} })).statusCode, 403);
  }
  assert.equal((await decide(first, 'reject')).statusCode, 200);
  assert.equal((await prices(a.key)).statusCode, 403);
  assert.equal((await order(a.key)).statusCode, 403);
  assert.equal((await me()).company.inn, second);
  const byPassword = () => call('POST', '/api/auth/login', { ip, body: { email, password } });
  assert.equal((await byPassword()).json.user.company.inn, second);
  assert.equal((await decide(second, 'reject')).statusCode, 200);
  assert.equal((await prices(b.key)).statusCode, 401);
  assert.equal((await byPassword()).statusCode, 401);
});
