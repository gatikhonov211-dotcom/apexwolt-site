const replenishmentSettingsKey = 'distribution-replenishment-v1';
let replenishmentSettings = {lookbackDays: 90, targetDays: 60, onlyNeeded: false};
try {
  const saved = JSON.parse(localStorage.getItem(replenishmentSettingsKey) || '{}');
  for (const key of ['lookbackDays', 'targetDays']) if (Number.isInteger(saved[key]) && saved[key] >= 1 && saved[key] <= 3650) replenishmentSettings[key] = saved[key];
  replenishmentSettings.onlyNeeded = saved.onlyNeeded === true;
} catch {}

function renderReplenishment(source, brand, onChange) {
  const host = $('replenishment');
  host.replaceChildren();
  const report = buildReplenishment(source, {...replenishmentSettings, brand});
  const form = el('form', '', 'replenishment-controls');
  for (const [key, title] of [['lookbackDays', 'Период расхода, дней'], ['targetDays', 'Запас на сколько дней']]) {
    const label = el('label', title), input = el('input');
    input.id = 'replenishment-' + key; input.name = key; input.type = 'number';
    input.min = '1'; input.max = '3650'; input.step = '1'; input.required = true;
    input.value = replenishmentSettings[key]; label.append(input); form.append(label);
  }
  const apply = el('button', 'Пересчитать'); apply.type = 'submit'; form.append(apply);
  const onlyLabel = el('label', '', 'replenishment-check'), only = el('input');
  only.type = 'checkbox'; only.checked = replenishmentSettings.onlyNeeded; only.id = 'replenishment-only-needed';
  onlyLabel.append(only, document.createTextNode('Только пополнение и проверка остатков')); form.append(onlyLabel);
  const save = () => {try {localStorage.setItem(replenishmentSettingsKey, JSON.stringify(replenishmentSettings));} catch {}};
  form.onsubmit = event => {
    event.preventDefault(); if (!form.reportValidity()) return;
    replenishmentSettings.lookbackDays = Number(form.elements.lookbackDays.value);
    replenishmentSettings.targetDays = Number(form.elements.targetDays.value);
    save(); onChange();
  };
  only.onchange = () => {replenishmentSettings.onlyNeeded = only.checked; save(); onChange();};
  host.append(form);
  const lastDay = new Date(Date.parse(report.to + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10);
  host.append(el('p', report.days ? 'Расход за ' + date(report.from) + ' — ' + date(lastDay) + ': ' + report.days + ' полных календарных дней, включая дни без продаж. Текущий день снимка исключён.' : 'В снимке ещё нет полных календарных дней для расчёта.', 'hint'));
  if (report.historyLimited) host.append(el('p', 'История начинается ' + date(source.start) + ': вместо ' + report.lookbackDays + ' дней использовано ' + report.days + '. Средний расход рассчитан по доступному периоду.', 'replenishment-warning'));
  if (report.stockLimited) host.append(el('p', 'По ' + report.rows.filter(row => row.stockAccess !== 'complete').length + ' из ' + report.rows.length + ' позиций 1С предоставляет неполные складские данные. Остальные остатки проверены полным запросом. Остаток со звёздочкой и объём пополнения со знаком ≈ рассчитаны по доступным записям. Перед закупкой сверьте полный остаток. Если записи нет, показано «Нет данных», а потребность в пополнении не рассчитывается.', 'replenishment-warning'));
  const rules = el('details', '', 'replenishment-rules');
  rules.append(el('summary', 'Формула и состав расчёта'));
  rules.append(el('p', 'Средний расход = (отгруженное количество − возвраты) / число календарных дней периода. Требуемый запас = средний расход в день × ' + report.targetDays + ' дней. Пополнение = максимум из нуля и разницы требуемого запаса с физическим остатком по всем складам. Штуки округляются вверх до целых, другие единицы — до 0,001. Отрицательный расход после возвратов принимается равным нулю при планировании. Резервы и ожидаемые поступления не учтены. Это расчёт по нашим отгрузкам дистрибуции; оплата заказа и оценка продаж конечным покупателям его не ограничивают. В истории нет дней наличия товара: периоды отсутствия на складе могут занижать средний расход. Общий фильтр месяца здесь не применяется.', 'hint'));
  host.append(rules);
  const needle = $('search').value.trim().toLocaleLowerCase();
  let rows = report.rows.filter(row => !needle || [row.brand, row.article, row.item, row.sku].join(' ').toLocaleLowerCase().includes(needle));
  if (replenishmentSettings.onlyNeeded) rows = rows.filter(row => row.replenish > 0 || row.provisional || row.onHand < 0 || (row.replenish === null && row.required !== 0));
  const insufficient = rows.filter(row => row.replenish > 0).length;
  $('cards').replaceChildren();
  for (const [title, value, hint] of [
    ['Позиций в расчёте', rows.length, 'По бренду и поиску'],
    ['Ниже требуемого запаса', insufficient, report.stockLimited ? 'Предварительно, по доступным остаткам' : 'Позиции для пополнения'],
    ['Нужна сверка остатков', rows.filter(row => row.onHand === null || row.provisional || row.onHand < 0).length, 'Проверка перед закупкой'],
    ['Целевой запас', report.targetDays + ' дней', 'Средний расход за ' + report.days + ' дней']
  ]) {
    const card = el('article', '', 'card');
    card.append(el('div', title, 'k'), el('div', value, 'value'), el('div', hint, 'hint')); $('cards').append(card);
  }
  const number = value => value === null ? '—' : new Intl.NumberFormat('ru-RU', {maximumFractionDigits: 3}).format(value);
  const rate = value => value === null ? '—' : new Intl.NumberFormat('ru-RU', {maximumFractionDigits: 6}).format(value);
  return {heads: ['Бренд', 'Артикул', 'Позиция', 'Ед.', 'Расход за ' + report.days + ' дн.', 'Средний / день', 'Средний / 30 дней', 'Остаток', 'Запас на ' + report.targetDays + ' дн.', 'Пополнение', 'Остатка на дней', 'Статус'],
    rows: rows.map(row => [row.brand, row.article || '—', row.item, row.unit, number(row.consumed), rate(row.daily), number(row.monthly),
      row.onHand === null ? 'Нет данных' : number(row.onHand) + (row.provisional ? ' *' : ''), number(row.required),
      (row.provisional && row.replenish !== null ? '≈ ' : '') + number(row.replenish), row.provisional ? '—' : number(row.daysLeft), row.status])};
}
