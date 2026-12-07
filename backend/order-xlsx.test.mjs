import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
process.env.REG_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'apx-order-mail-'));
process.env.MAIL_MOCK = '1';
process.env.MANAGER_EMAILS = 'manager@example.test';
const require = createRequire(import.meta.url);
const XLSX = require('./xlsx.cjs');
const { orderAttachment } = await import('./order-xlsx.mjs');
const { notifyOrder } = await import('./mailer.mjs');
const sample = {
  id: 'AW-261207-ABCD', createdAt: '2026-12-07T10:00:00Z', status: 'new', partner: true, coefficient: 0.5,
  company: { name: 'ООО Тест', inn: '0012345678' }, contact: { name: 'Тест', phone: '+79000000000', email: 'buyer@example.test' },
  items: [{ sku: '7/14/04', title: '=HYPERLINK("test")', qty: 2, partnerPrice: 1234.56, retail: 5190 }, { sku: 'UNKNOWN', title: 'Цена уточняется', qty: 1, partnerPrice: null, retail: null }], total: 2469.12
};
function checkFile(buffer) {
  const book = XLSX.read(buffer, { type: 'buffer' });
  assert.deepEqual(book.SheetNames, ['Заказ']);
  const s = book.Sheets.Заказ;
  assert.equal(s.B5.v, '0012345678');
  assert.equal(s.C13.v, '7/14/04');
  assert.equal(s.A13.t, 's');
  assert.equal(s.D13.t, 's'); assert.equal(s.D13.f, undefined);
  assert.equal(s.E13.v, 2); assert.equal(s.F13.v, 1234.56); assert.equal(s.G13.v, 2469.12);
  assert.equal(s.H13.v, 'Цена партнёра');
  assert.equal(s.F14.v, 'По запросу'); assert.equal(s.G14.v, 'По запросу');
  assert.equal(s.B16.v, 2469.12);
  const visible = XLSX.utils.sheet_to_json(s, { header: 1 }).flat().join(' ');
  assert.ok(!/коэффициент|себестоимость|закупочная/i.test(visible));
}
test('Excel заказа: один лист, цена партнёра, точные суммы, безопасный текст', () => {
  const file = orderAttachment(sample);
  assert.equal(file.filename, 'Заказ-AW-261207-ABCD.xlsx');
  checkFile(file.content);
});
test('Подтверждение покупателю содержит открываемое Excel-вложение с его ценой', async () => {
  assert.equal(await notifyOrder(sample), true);
  const files = fs.readdirSync(path.join(process.env.REG_DATA_DIR, 'outbox'));
  const emails = files.map(f => fs.readFileSync(path.join(process.env.REG_DATA_DIR, 'outbox', f), 'utf8'));
  assert.equal(emails.length, 2);
  const client = emails.find(s => /^To: buyer@example\.test\r?$/m.test(s));
  assert.ok(client);
  const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const at = client.indexOf(mime); assert.ok(at > 0);
  const part = client.slice(at), blank = part.match(/\r?\n\r?\n/);
  assert.ok(blank);
  const data = part.slice(blank.index + blank[0].length).split(/\r?\n--/)[0].replace(/\s/g, '');
  checkFile(Buffer.from(data, 'base64'));
});
