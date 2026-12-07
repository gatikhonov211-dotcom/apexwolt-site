// Письмо и скачивание используют один генератор листа; цены берутся из сохранённого сервером заказа.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const XLSX = require('./xlsx.cjs');
const { createWorkbook } = require('./order-workbook.cjs');
const identifiers = require('./product-identifiers.json');
const products = Object.entries(identifiers).map(([sku, p]) => ({ sku, ...p }));
export function orderAttachment(order) {
  const workbook = createWorkbook(order, products, XLSX);
  return { filename: 'Заказ-' + order.id + '.xlsx', content: XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }), contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
}
