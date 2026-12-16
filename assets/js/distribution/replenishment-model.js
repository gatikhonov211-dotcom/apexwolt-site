// Shared by the buildless browser UI and Node's calculation tests.
function buildReplenishment(source, options = {}) {
  const lookbackDays = options.lookbackDays ?? 90, targetDays = options.targetDays ?? 60;
  for (const value of [lookbackDays, targetDays]) {
    if (!Number.isInteger(value) || value < 1 || value > 3650) throw new RangeError('Период должен быть целым числом от 1 до 3650 дней.');
  }
  const day = 86400000, end = Date.parse(source.today + 'T00:00:00Z');
  const beginning = Date.parse(source.start + 'T00:00:00Z');
  if (!Number.isFinite(end) || !Number.isFinite(beginning) || beginning > end) throw new RangeError('Неверные даты снимка.');
  const start = Math.max(beginning, end - lookbackDays * day);
  const from = new Date(start).toISOString().slice(0, 10), to = source.today;
  const days = Math.round((end - start) / day), groups = new Map();
  const excluded = new Set(source.excludedSalesArticles || []);
  const excludedSkus = new Set([...source.sales, ...source.stock].filter(row => excluded.has((row.article || '').trim())).map(row => row.sku));
  const include = row => (!options.brand || row.brand === options.brand) && !excludedSkus.has(row.sku) && !excluded.has((row.article || '').trim());
  function group(row) {
    const key = JSON.stringify([row.sku, row.unit]);
    if (!groups.has(key)) groups.set(key, {
      sku: row.sku, article: row.article || '', item: row.item, brand: row.brand, unit: row.unit,
      consumed: 0, stockQty: 0, hasStock: false, invalidSales: false, invalidStock: false
    });
    return groups.get(key);
  }
  for (const sale of source.sales.filter(include)) {
    const row = group(sale);
    if (sale.date >= from && sale.date < to) {
      if (Number.isFinite(sale.qty)) row.consumed += sale.qty;
      else row.invalidSales = true;
    }
  }
  for (const stock of source.stock.filter(include)) {
    const row = group(stock);
    row.hasStock = true;
    if (Number.isFinite(stock.qty)) row.stockQty += stock.qty;
    else row.invalidStock = true;
  }
  const roundUp = (qty, unit) => {
    const step = /^(шт\.?|штук[аи]?)$/iu.test(unit.trim()) ? 1 : 0.001;
    return Number((Math.ceil((qty - 1e-10) / step) * step).toFixed(3));
  };
  const rows = [...groups.values()].map(row => {
    const daily = days && !row.invalidSales ? Math.max(0, row.consumed) / days : null;
    const stockAccess = source.stockCoverage?.[row.sku] || (source.stockLimited ? 'partial' : 'complete');
    const onHand = row.invalidStock || (!row.hasStock && stockAccess !== 'complete') ? null : row.stockQty;
    const required = daily === null ? null : roundUp(daily * targetDays, row.unit);
    const replenish = required === null || onHand === null ? null : roundUp(Math.max(0, required - onHand), row.unit);
    const daysLeft = daily > 0 && onHand !== null ? Math.max(0, onHand) / daily : null;
    let status = required === null ? 'Недостаточно истории' : onHand === null ? 'Нет доступного остатка' :
      onHand < 0 ? 'Отрицательный остаток · сверить' : daily === 0 ? 'Нет расхода за период' :
      replenish > 0 ? 'Пополнить' : 'Запаса достаточно';
    const provisional = stockAccess !== 'complete' && onHand !== null;
    if (provisional) status += ' · предварительно';
    return {...row, daily, monthly: daily === null ? null : daily * 30, onHand, required, replenish, daysLeft, provisional, status, stockAccess};
  });
  rows.sort((a, b) => {
    const priority = row => row.required === null || (row.onHand === null && row.required > 0) ? 3 : row.replenish > 0 ? 2 : 1;
    return priority(b) - priority(a) || (a.daysLeft ?? Infinity) - (b.daysLeft ?? Infinity) || a.brand.localeCompare(b.brand) || a.item.localeCompare(b.item);
  });
  return {from, to, days, lookbackDays, targetDays, historyLimited: days < lookbackDays, stockLimited: rows.some(row => row.stockAccess !== 'complete'), rows};
}
if (typeof module !== 'undefined') module.exports = {buildReplenishment};
