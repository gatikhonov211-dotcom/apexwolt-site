let cityFilter = '', cityUnit = 'шт';
const reportCities = ['Братск', 'Иркутск', 'Новосибирск', 'Другой / не определён'];

function renderCities(source, brand, period, onChange) {
  clearDynamics();
  const host = $('dynamics'), report = source.cityReport;
  if (!report) {
    host.append(el('p', 'В сохранённом снимке пока нет адресов доставки и статусов заказов. Нажмите «Обновить» при подключённой 1С.', 'city-wide'));
    return {rows: [], available: false};
  }
  const units = [...new Set([...report.shipments, ...report.resales].map(row => row.unit))].sort();
  if (!units.includes(cityUnit)) cityUnit = units[0] || 'шт';
  const controls = el('div', '', 'city-controls city-wide');
  for (const [label, id, values, value, update] of [
    ['Город доставки', 'city-filter', [['', 'Все города'], ...reportCities.map(city => [city, city])], cityFilter, next => cityFilter = next],
    ['Единица', 'city-unit', units.map(unit => [unit, unit]), cityUnit, next => cityUnit = next]
  ]) {
    const field = el('label', label), select = el('select');
    select.id = id;
    for (const [key, title] of values) select.add(new Option(title, key));
    select.value = value;
    select.onchange = () => {update(select.value); onChange();};
    field.append(select); controls.append(field);
  }
  host.append(controls);
  const rules = el('details', '', 'city-wide city-rules');
  rules.append(el('summary', 'Как считается оценка продаж клиента'));
  rules.append(el('p', 'Первый заказ 10 шт., повторный 4 шт. того же товара — считаем проданными предыдущие 10 шт. Оба заказа должны быть полностью оплачены и отгружены. Каждая поставка засчитывается один раз; последняя не засчитывается. Учитываются товар, характеристика и единица измерения. Наши отгрузки отнесены к дате реализации с учётом возвратов, оценка — к дате повторного заказа, подтверждённого на дату снимка. Это оценка по заказам текущего года; фактические продажи конечным покупателям могут отличаться. Пустые адреса и адреса вне трёх городов показаны в отдельной группе.', 'hint'));
  host.append(rules);
  const needle = $('search').value.trim().toLocaleLowerCase();
  const matches = row => (!brand || row.brand === brand) && row.date.startsWith(period) &&
    row.unit === cityUnit && (!cityFilter || row.city === cityFilter) &&
    (!needle || [partnerName(row.code), row.code, row.city].join(' ').toLocaleLowerCase().includes(needle));
  const shipments = report.shipments.filter(matches), resales = report.resales.filter(matches);
  const unitValue = value => fmt(value) + ' ' + cityUnit;
  $('cards').replaceChildren();
  for (const [title, value, hint] of [
    ['Наши отгрузки', unitValue(sum(shipments, 'qty')), 'С учётом возвратов за период'],
    ['Продажи клиентов · оценка', unitValue(sum(resales, 'qty')), 'Предыдущие поставки по повторным заказам'],
    ['Клиентов с отгрузками', new Set(shipments.map(row => row.code)).size, 'По выбранным условиям'],
    ['Подтверждений по позициям', resales.length, 'Повторный заказ оплачен и отгружен']
  ]) {
    const card = el('article', '', 'card');
    card.append(el('div', title, 'k'), el('div', value, 'value'), el('div', hint, 'hint'));
    $('cards').append(card);
  }
  const cityNames = cityFilter ? [cityFilter] : reportCities;
  addDynamicsChart(host, {
    title: 'Отгрузки и оценка продаж клиентов, ' + cityUnit,
    description: 'Город — из адреса доставки заказа. Последняя поставка каждой позиции ожидает подтверждения повторным заказом.',
    labels: cityNames.map(city => city === 'Другой / не определён' ? 'Прочие' : city),
    selectedIndex: -1, unit: cityUnit, slantedLabels: true, pointHint: 'Наведите на город, чтобы увидеть значения.',
    series: [
      {name: 'Наши отгрузки', color: 'teal', values: cityNames.map(city => sum(shipments.filter(row => row.city === city), 'qty'))},
      {name: 'Продажи клиентов · оценка', color: 'blue', values: cityNames.map(city => sum(resales.filter(row => row.city === city), 'qty'))}
    ]
  });
  const coverage = el('p', 'Статусы из 1С на ' + fullDate(report.updatedAt) + '. Полностью оплачено и отгружено заказов: ' +
    report.eligibleOrders + ' из ' + report.totalOrders + ' в сохранённой выборке за год. Это общая проверка статусов до фильтров вкладки.', 'hint city-wide');
  if (report.unmatched) coverage.append(' Не удалось связать с адресом строк отгрузок: ' + report.unmatched + '; они не включены в распределение.');
  host.append(coverage);
  const details = el('details', '', 'chart-debt-table city-wide');
  details.append(el('summary', 'Какие поставки засчитаны как проданные клиентами · ' + resales.length));
  if (!resales.length) details.append(el('p', 'Нет подтверждённых повторов по выбранным условиям. Это не означает, что клиент ничего не продал: нужна полная оплата и отгрузка повторного заказа.', 'hint'));
  else {
    const table = el('table'), head = el('tr'), thead = el('thead'), tbody = el('tbody');
    ['Город', 'Клиент', 'Артикул', 'Позиция', 'Предыдущий заказ', 'Повторный заказ', 'Дата повтора', 'Оценка, ' + cityUnit].forEach(text => head.append(el('th', text)));
    thead.append(head); table.append(thead, tbody);
    for (const row of resales) {
      const tr = el('tr');
      [row.city, partnerName(row.code), row.article, row.item, row.doc + ' · ' + date(row.previousDate), row.nextDoc, date(row.date), fmt(row.qty)]
        .forEach((value, index) => tr.append(el('td', value, index === 7 ? 'num' : '')));
      tbody.append(tr);
    }
    details.append(table);
  }
  host.append(details);
  const groups = new Map();
  for (const [records, field] of [[shipments, 'shipped'], [resales, 'resold']]) for (const row of records) {
    const key = JSON.stringify([row.city, row.code]);
    if (!groups.has(key)) groups.set(key, {city: row.city, code: row.code, shipped: 0, resold: 0, orders: new Set(), confirmations: 0});
    const group = groups.get(key);
    group[field] += row.qty;
    if (field === 'shipped') group.orders.add(row.doc);
    else group.confirmations++;
  }
  return {available: true, rows: [...groups.values()].sort((a, b) => reportCities.indexOf(a.city) - reportCities.indexOf(b.city) || b.shipped - a.shipped)
    .map(row => [row.city, partnerName(row.code), row.code, unitValue(row.shipped), unitValue(row.resold), row.orders.size, row.confirmations])};
}
