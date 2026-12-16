export function summarizeSales(source) {
  if (!source) return [];
  const months = new Map();
  const end = source.today.slice(0, 7);
  for (let month = source.start.slice(0, 7); month <= end;) {
    months.set(month, { month, asOf: source.today, revenue: 0, cost: 0, coveredRevenue: 0, uncosted: 0 });
    const [year, number] = month.split('-').map(Number);
    month = new Date(Date.UTC(year, number, 1)).toISOString().slice(0, 7);
  }
  for (const sale of source.sales) {
    const totals = months.get(sale.date.slice(0, 7));
    if (!totals) continue;
    const net = Math.round(sale.revenue * 100);
    const costOfSale = Math.round(sale.cost * 100);
    totals.revenue += net;
    totals.cost += costOfSale;
    if (!costOfSale && net) totals.uncosted++;
    else totals.coveredRevenue += net;
  }
  return [...months.values()];
}

export function monthlyProfitability(sales, expenses, month) {
  const entries = expenses.filter(entry => entry.month === month);
  const additional = entries.reduce((sum, entry) => sum + (entry.status === 'included' ? entry.amount : 0), 0);
  const pending = entries.reduce((sum, entry) => sum + (entry.status === 'pending' ? entry.amount : 0), 0);
  const totals = { additional, pending, entries, revenue: null, cost: null, profit: null, margin: null };
  const monthSales = sales.find(row => row.month === month);
  if (!monthSales) return totals;
  const { coveredRevenue, cost } = monthSales;
  const profit = coveredRevenue - cost - additional;
  return { ...totals, ...monthSales, profit, margin: coveredRevenue > 0 ? profit / coveredRevenue * 100 : null };
}
