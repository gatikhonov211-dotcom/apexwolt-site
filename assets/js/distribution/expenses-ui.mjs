import { monthlyProfitability } from './profitability.mjs?v=1ebd940f8d';

const byId = id => document.getElementById(id);
const month = byId('expenses-month');
const form = byId('expenses-form');
const date = byId('expense-date');
const amount = byId('expense-amount');
const category = byId('expense-category');
const status = byId('expense-status');
const note = byId('expense-note');
const cancel = byId('expense-cancel');
const submit = byId('expense-submit');
const message = byId('expense-message');
const money = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB' });
const percent = new Intl.NumberFormat('ru-RU', { style: 'percent', maximumFractionDigits: 2 });
const localDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Krasnoyarsk' }).format();
const readOnly = document.documentElement.dataset.distribution === 'online';
let sales = [], entries = null, inputId, revision, saving = false;

month.value = localDay.slice(0, 7);
if (new URLSearchParams(location.search).get('view') === 'profitability') byId('profitability').open = true;

function resetForm() {
  form.reset();
  inputId = crypto.randomUUID();
  revision = 0;
  cancel.hidden = true;
  submit.textContent = 'Добавить расход';
}

function render() {
  if (!month.value) return;
  const report = monthlyProfitability(sales, entries || [], month.value);
  for (const key of ['revenue', 'cost', 'additional', 'profit', 'margin']) {
    const value = entries === null && ['additional', 'profit', 'margin'].includes(key) ? null : report[key];
    byId('profit-' + key).textContent = value === null ? '—' : key === 'margin' ? percent.format(value / 100) : money.format(value / 100);
  }
  const messages = [];
  if (entries === null) messages.push('Журнал расходов пока недоступен.');
  else if (report.pending) messages.push('К подтверждению ' + money.format(report.pending / 100) + '.');
  if (report.profit === null) messages.push('За этот месяц нет снимка продаж 1С.');
  else if (report.uncosted) {
    messages.push('Итог предварительный. Из расчёта исключена выручка без себестоимости ' +
      money.format((report.revenue - report.coveredRevenue) / 100) + '.');
  }
  if (report.asOf) messages.push('Снимок 1С по ' + report.asOf.split('-').reverse().join('.') + '.');
  byId('profit-coverage').textContent = messages.join(' ');
  form.hidden = readOnly || entries === null;
  byId('expenses-empty').hidden = entries === null || report.entries.length > 0;
  byId('expense-table').hidden = report.entries.length === 0;
  const rows = report.entries.map(entry => {
    const row = document.createElement('tr');
    const categoryLabel = category.querySelector('option[value="' + entry.category + '"]').textContent;
    const statusLabel = status.querySelector('option[value="' + entry.status + '"]').textContent;
    const rowValues = [entry.date ? entry.date.split('-').reverse().join('.') : '—', categoryLabel, entry.note, money.format(entry.amount / 100), statusLabel];
    rowValues.forEach((value, index) => {
      const cell = row.insertCell();
      cell.textContent = value;
      if (index === 3) cell.className = 'num';
    });
    if (readOnly) return row;
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'link';
    edit.textContent = 'Изменить';
    edit.setAttribute('aria-label', 'Изменить расход: ' + entry.note);
    edit.onclick = () => {
      if (saving) return;
      inputId = entry.id;
      revision = entry.revision;
      date.value = entry.date || '';
      category.value = entry.category;
      status.value = entry.status;
      amount.value = new Intl.NumberFormat('ru-RU', { useGrouping: false, minimumFractionDigits: 2 }).format(entry.amount / 100);
      note.value = entry.note;
      cancel.hidden = false;
      submit.textContent = 'Сохранить изменения';
      message.textContent = '';
      note.focus();
    };
    row.insertCell().append(edit);
    return row;
  });
  byId('expense-rows').replaceChildren(...rows);
}

month.addEventListener('change', () => {
  if (!month.value) return;
  date.min = month.value + '-01';
  const [year, number] = month.value.split('-').map(Number);
  date.max = month.value + '-' + new Date(Date.UTC(year, number, 0)).getUTCDate();
  resetForm();
  message.textContent = '';
  render();
});
month.dispatchEvent(new Event('change'));
cancel.onclick = () => { resetForm(); message.textContent = ''; };

form.onsubmit = async event => {
  event.preventDefault();
  if (saving) return;
  const entered = amount.value.replace(/\s/g, '');
  if (!/^\d{1,9}([,.]\d{1,2})?$/.test(entered) || Number(entered.replace(',', '.')) <= 0) {
    message.textContent = 'Укажите сумму в рублях с точностью до копеек.';
    amount.focus();
    return;
  }
  const [rubles, fraction = ''] = entered.split(/[,.]/);
  const expense = {
    id: inputId, revision, month: month.value, date: date.value || null, category: category.value,
    amount: Number(rubles) * 100 + Number(fraction.padEnd(2, '0')), status: status.value, note: note.value
  };
  saving = true;
  submit.disabled = cancel.disabled = month.disabled = true;
  message.textContent = 'Сохраняем…';
  try {
    const response = await window.B2BDashboard.saveExpense(expense);
    if (!response) { message.textContent = 'Не удалось сохранить. Проверьте доступ и повторите.'; return; }
    const result = await response.json();
    if (!response.ok) { message.textContent = result.error || 'Не удалось сохранить расход.'; return; }
    entries = result.expenses;
    resetForm();
    render();
    message.textContent = 'Расход сохранён.';
  } catch {
    message.textContent = 'Не удалось подтвердить сохранение. Повторите попытку.';
  } finally {
    saving = false;
    submit.disabled = cancel.disabled = month.disabled = false;
  }
};

window.ExpenseDashboard = {
  update({ sales: nextSales, entries: nextEntries }) {
    const changed = JSON.stringify(nextSales) !== JSON.stringify(sales) || JSON.stringify(nextEntries) !== JSON.stringify(entries);
    sales = nextSales;
    entries = nextEntries ?? null;
    if (changed) render();
  }
};
