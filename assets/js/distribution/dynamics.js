const monthsRu = ['Янв', 'Фев', 'Мар', 'Апр', 'Май', 'Июн', 'Июл', 'Авг', 'Сен', 'Окт', 'Ноя', 'Дек'];
let dynamicsObservers = [];

function clearDynamics() {
  dynamicsObservers.forEach(observer => observer.disconnect());
  dynamicsObservers = [];
  document.getElementById('dynamics').replaceChildren();
}

function monthlyDynamics(source, brand) {
  const year = source.start.slice(0, 4);
  const lastMonth = source.today.startsWith(year) ? Number(source.today.slice(5, 7)) : 12;
  return Array.from({length: lastMonth}, (_, index) => {
    const month = year + '-' + String(index + 1).padStart(2, '0');
    const matching = row => (!brand || row.brand === brand) && row.date.startsWith(month);
    const sales = source.sales.filter(matching);
    const orders = source.orders.filter(matching);
    return {
      month,
      label: monthsRu[index],
      revenue: sum(sales, 'revenue'),
      orders: sum(orders.filter(row => currency(row.currency) === '₽'), 'amount'),
      markup: markup(sales),
      orderCount: new Set(orders.map(row => row.doc + '|' + row.date)).size,
      otherCurrencies: orders.filter(row => currency(row.currency) !== '₽').length
    };
  }).map((row, index, rows) => ({
    ...row,
    growth: index > 0 && rows[index - 1].revenue > 0
      ? (row.revenue / rows[index - 1].revenue - 1) * 100
      : null
  }));
}

function chartNumber(value, percent) {
  if (percent) return fmt(value) + '%';
  const absolute = Math.abs(value);
  if (absolute >= 1000000) return fmt(value / 1000000) + ' млн';
  if (absolute >= 1000) return fmt(value / 1000) + ' тыс.';
  return fmt(value);
}

function addDynamicsChart(host, options) {
  const article = el('article', '', 'chart-card');
  article.append(el('h3', options.title), el('p', options.description, 'hint'));
  const legend = el('div', '', 'chart-legend');
  for (const series of options.series) {
    const label = el('span', series.name);
    label.className = 'legend-' + series.color;
    legend.append(label);
  }
  article.append(legend);
  const canvas = el('canvas');
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', options.title + '. Точные значения доступны в таблице и при наведении.');
  const hint = el('div', options.pointHint || 'Наведите на месяц, чтобы увидеть значения.', 'chart-hint');
  hint.setAttribute('aria-live', 'polite');
  article.append(canvas, hint);
  host.append(article);
  const colors = {teal: '#087f73', blue: '#4974b8', amber: '#bc7020', red: '#b44236'};
  let geometry;

  function draw() {
    const width = Math.max(1, article.clientWidth - 36);
    const height = 250;
    const scale = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const context = canvas.getContext('2d');
    context.scale(scale, scale);
    const slanted = options.slantedLabels && width < 600;
    const left = 76, right = width - 12, top = 16, bottom = height - (slanted ? 85 : 42);
    const values = options.series.flatMap(series => series.values.filter(value => value !== null));
    let minimum = Math.min(0, ...values), maximum = Math.max(0, ...values);
    if (minimum === maximum) maximum = minimum + 1;
    const padding = (maximum - minimum) * 0.12;
    if (minimum < 0) minimum -= padding;
    maximum += padding;
    const y = value => bottom - (value - minimum) / (maximum - minimum) * (bottom - top);
    const step = (right - left) / Math.max(1, options.labels.length);
    context.font = '12px Segoe UI, sans-serif';
    context.textBaseline = 'middle';
    for (let i = 0; i <= 4; i++) {
      const value = minimum + (maximum - minimum) * i / 4;
      context.strokeStyle = '#e1e9ec';
      context.beginPath();
      context.moveTo(left, y(value));
      context.lineTo(right, y(value));
      context.stroke();
      context.fillStyle = '#526875';
      context.textAlign = 'right';
      context.fillText(chartNumber(value, options.percent), left - 8, y(value));
    }
    if (options.selectedIndex >= 0) {
      context.fillStyle = '#edf6f4';
      context.fillRect(left + step * options.selectedIndex, top, step, bottom - top);
    }
    context.strokeStyle = '#94aab4';
    context.beginPath();
    context.moveTo(left, y(0));
    context.lineTo(right, y(0));
    context.stroke();
    options.series.forEach((series, seriesIndex) => {
      const color = colors[series.color];
      context.fillStyle = color;
      context.strokeStyle = color;
      if (options.line) {
        context.lineWidth = 2;
        context.beginPath();
        let connected = false;
        series.values.forEach((value, i) => {
          if (value === null) { connected = false; return; }
          const x = left + step * (i + 0.5);
          if (connected) context.lineTo(x, y(value));
          else context.moveTo(x, y(value));
          connected = true;
        });
        context.stroke();
        series.values.forEach((value, i) => {
          if (value === null) return;
          context.beginPath();
          context.arc(left + step * (i + 0.5), y(value), 3.5, 0, Math.PI * 2);
          context.fill();
        });
      } else {
        const barWidth = Math.max(1, Math.min(22, step * 0.72 / options.series.length));
        series.values.forEach((value, i) => {
          if (value === null) return;
          const x = left + step * (i + 0.5) + (seriesIndex - options.series.length / 2) * barWidth;
          context.fillRect(x, Math.min(y(0), y(value)), barWidth - 1, Math.abs(y(value) - y(0)));
        });
      }
    });
    context.fillStyle = '#526875';
    context.textAlign = slanted ? 'right' : 'center';
    context.font = '12px Segoe UI, sans-serif';
    options.labels.forEach((label, i) => {
      const x = left + step * (i + 0.5);
      context.save();
      context.translate(x, bottom + 20);
      if (slanted) context.rotate(-Math.PI / 4);
      else if (step < 45) context.rotate(-Math.PI / 5);
      context.fillText(label, 0, 0);
      context.restore();
    });
    geometry = {left, right, step};
  }

  function showPoint(event) {
    if (!geometry || !options.labels.length) return -1;
    const x = event.clientX - canvas.getBoundingClientRect().left;
    if (x < geometry.left || x >= geometry.right) return -1;
    const index = Math.floor((x - geometry.left) / geometry.step);
    hint.textContent = options.labels[index] + ' · ' + options.series.map(series => {
      const value = series.values[index];
      return series.name + ' ' + (value === null ? '—' : options.percent ? fmt(value) + '%' : options.unit ? fmt(value) + ' ' + options.unit : rub(value));
    }).join(' · ');
    return index;
  }
  canvas.addEventListener('pointermove', showPoint);
  canvas.addEventListener('click', event => {
    const index = showPoint(event);
    if (index >= 0 && options.onSelect) options.onSelect(index);
  });
  const observer = new ResizeObserver(draw);
  observer.observe(article);
  dynamicsObservers.push(observer);
  requestAnimationFrame(draw);
}

function renderDynamics(source, brand, selectedMonth, onSelect) {
  clearDynamics();
  const host = document.getElementById('dynamics');
  const months = monthlyDynamics(source, brand);
  const selectedIndex = months.findIndex(row => row.month === selectedMonth);
  addDynamicsChart(host, {
    title: 'Продажи и заказы по месяцам',
    description: 'Продажи без НДС с учётом возвратов, заказы с НДС. Нажмите на месяц для выбора периода.',
    labels: months.map(row => row.label),
    selectedIndex,
    series: [
      {name: 'Продажи без НДС', color: 'teal', values: months.map(row => row.revenue)},
      {name: 'Заказы с НДС, ₽', color: 'blue', values: months.map(row => row.orders)}
    ],
    onSelect: index => onSelect(months[index].month)
  });
  addDynamicsChart(host, {
    title: 'Рост продаж к предыдущему месяцу',
    description: 'Изменение выручки в процентах. При нулевой или отрицательной базе процент не рассчитывается.',
    labels: months.map(row => row.label),
    selectedIndex,
    percent: true,
    line: true,
    series: [{name: 'Рост', color: 'teal', values: months.map(row => row.growth)}],
    onSelect: index => onSelect(months[index].month)
  });
  const debt = source.debt.filter(row => !brand || row.brand === brand);
  const dueMonths = new Map();
  for (const row of debt) {
    const key = row.due > '0001-01-01' ? row.due.slice(0, 7) : 'Без срока';
    if (!dueMonths.has(key)) dueMonths.set(key, {late: 0, future: 0});
    const bucket = row.due > '0001-01-01' && row.due < source.today ? 'late' : 'future';
    dueMonths.get(key)[bucket] += row.amount;
  }
  const dueKeys = [...dueMonths.keys()].sort();
  addDynamicsChart(host, {
    title: 'Текущая задолженность по срокам оплаты',
    description: 'Открытый долг на дату снимка, сгруппированный по месяцу срока оплаты. Статус просрочки определён на дату снимка.',
    labels: dueKeys,
    selectedIndex: -1,
    series: [
      {name: 'Просрочено', color: 'red', values: dueKeys.map(key => dueMonths.get(key).late)},
      {name: 'Остальной долг', color: 'blue', values: dueKeys.map(key => dueMonths.get(key).future)}
    ]
  });
  const dueTable = el('details', '', 'chart-debt-table');
  dueTable.append(el('summary', 'Суммы задолженности по срокам оплаты'));
  const table = el('table');
  const head = el('tr');
  ['Срок оплаты', 'Просрочено, ₽', 'Остальной долг, ₽'].forEach(title => head.append(el('th', title)));
  const thead = el('thead');
  thead.append(head);
  table.append(thead);
  const body = el('tbody');
  for (const key of dueKeys) {
    const row = el('tr');
    row.append(el('td', key), el('td', rub(dueMonths.get(key).late), 'num'), el('td', rub(dueMonths.get(key).future), 'num'));
    body.append(row);
  }
  table.append(body);
  dueTable.append(table);
  host.append(dueTable);
  const incomplete = source.today.slice(0, 7);
  return {
    pendingMarkup: months.some(row => row.markup.pendingMarkup),
    rows: months.map(row => [
      row.label + ' ' + source.start.slice(0, 4) + (row.month === incomplete ? ' · неполный' : ''),
      rub(row.revenue), rub(row.orders), row.growth === null ? '—' : fmt(row.growth) + '%',
      row.orderCount, row.markup.val + (row.markup.unknown ? ' *' : '')
    ]),
    otherCurrencies: months.some(row => row.otherCurrencies > 0)
  };
}
