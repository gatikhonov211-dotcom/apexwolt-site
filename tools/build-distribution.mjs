import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
if (!process.argv[2]) throw new Error('Укажите папку distribution-dashboard.');
const source = path.resolve(process.argv[2], 'web');
const assetPath = 'assets/js/distribution/';
const target = path.join(root, assetPath);
const files = ['dynamics.js', 'cities.js', 'replenishment-model.js', 'replenishment.js',
  'style.css', 'expenses.css', 'profitability.mjs', 'expenses-ui.mjs', 'app.js'];
await fs.mkdir(target, { recursive: true });
const hashes = new Map();
const digest = content => createHash('sha256').update(content).digest('hex').slice(0, 10);
const exact = (text, before, after) => {
  if (!text.includes(before)) throw new Error('Не найдена точка сборки: ' + before);
  return text.replace(before, after);
};

for (const file of files) {
  let content = await fs.readFile(path.join(source, file), 'utf8');
  if (file === 'expenses-ui.mjs') content = exact(content, './profitability.mjs', './profitability.mjs?v=' + hashes.get('profitability.mjs'));
  if (file === 'app.js') {
    content = exact(content, 'if(window.B2BDashboard.hasAccess()){poll();setInterval(poll,7000)}', `
window.refreshOverview = poll;
if (window.B2BDashboard.hasAccess()) {
  poll();
  setInterval(() => { if (document.visibilityState === 'visible') poll(); }, 60000);
}
`);
  }
  content = content.replace(/\r\n/g, '\n').trimEnd() + '\n';
  hashes.set(file, digest(content));
  await fs.writeFile(path.join(target, file), content);
}
hashes.set('online.js', digest(await fs.readFile(path.join(target, 'online.js'))));
for (const file of ['config.js', 'auth.js']) {
  hashes.set(file, digest(await fs.readFile(path.join(root, 'assets/js', file))));
}

hashes.set('budget.js', digest(await fs.readFile(path.join(target, 'budget.js'))));
let html = await fs.readFile(path.join(source, 'index.html'), 'utf8');
html = exact(html, '<html lang="ru">', '<html lang="ru" data-distribution="online">');
html = exact(html, '<title>', '<meta name="robots" content="noindex, nofollow"><meta name="referrer" content="no-referrer"><title>');
html = exact(html, 'Дистрибуция · Финансы и продажи</title>', 'Дистрибуция — APEXWOLT B2B</title>');
html = exact(html, '<script src="b2b.js" defer></script>',
  '<script src="assets/js/config.js?v=' + hashes.get('config.js') + '" defer></script>' +
  '<script src="assets/js/auth.js?v=' + hashes.get('auth.js') + '" defer></script><script src="budget.js" defer></script><script src="online.js" defer></script>');
html = html.replace(/(href|src)="([\w.-]+\.(?:m?js|css))"/g,
  (tag, attribute, file) => hashes.has(file) ? attribute + '="' + assetPath + file + '?v=' + hashes.get(file) + '"' : tag);
const styles = [];
for (const file of ['app.css', 'distribution.css']) {
  const asset = 'assets/css/' + file;
  const version = createHash('sha1').update(await fs.readFile(path.join(root, asset))).digest('hex').slice(0, 8);
  styles.push('<link rel="stylesheet" href="' + asset + '?v=' + version + '">');
}
const lastBaseStyle = '<link rel="stylesheet" href="' + assetPath + 'expenses.css?v=' + hashes.get('expenses.css') + '">';
html = exact(html, lastBaseStyle, lastBaseStyle + '\n<link rel="icon" href="assets/img/favicon.svg" type="image/svg+xml">\n' + styles.join('\n'));
html = exact(html, '<body><header><div class="wrap bar"><div class="word"><b>Д</b> Дистрибуция</div><div id="status" role="status"></div><button id="refresh" hidden>Обновить 1С</button></div></header>', `
<body>
<a class="skip-link" href="#dashboard-content">К содержимому</a>
<header class="site-header distribution-header">
  <div class="header-inner">
    <a class="brand" href="index.html" aria-label="APEXWOLT — на главную"><img src="assets/img/apexwolt-logo.svg" alt="APEXWOLT" width="158" height="85"></a>
    <div id="status" role="status"></div>
    <a href="admin.html" class="button button-ghost">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12H5m7 7-7-7 7-7"/></svg>
      В админку
    </a>
    <button id="refresh" hidden>Обновить 1С</button>
  </div>
</header>
<div id="dashboard-content" tabindex="-1">
<main class="page" id="dashboard-access" aria-labelledby="dashboard-access-title">
  <div class="distribution-access">
    <h1 id="dashboard-access-title">Дистрибуция</h1>
    <p id="dashboard-access-message" role="status">Войдите под аккаунтом владельца APEXWOLT.</p>
    <a class="button button-dark" href="admin.html" id="dashboard-admin-link">Перейти в админку APEXWOLT</a>
  </div>
</main>
`.trimStart());
html = exact(html, '<section class="wrap" id="dashboard-access" aria-label="Вход в дашборд"><p id="dashboard-access-message" role="status">Откройте дашборд из кабинета администратора.</p><a href="https://b2b.apexwoltshop.ru/admin.html" id="dashboard-admin-link">Перейти в админку APEXWOLT</a></section>', '');
html = exact(html, '<main class="wrap" id="dashboard-main" hidden><section class="heading"><div><div id="date"></div><h1>Финансы и продажи</h1></div>', `
<main class="page distribution-page" id="dashboard-main" hidden>
  <div class="breadcrumbs">
    <a href="admin.html">Админка</a><span aria-hidden="true">/</span><span aria-current="page">Дистрибуция</span>
  </div>
  <section class="heading">
    <div>
      <h1>Финансы и продажи</h1>
      <div class="distribution-dates">
        <span id="date"></span>
        <span id="dashboard-cloud-date" class="hint" role="status"></span>
      </div>
    </div>`.trimStart());
html = exact(html, '</main></body>', '</main>\n</div>\n</body>');
html = exact(html, '</details><section id="cards"></section>', '</details>');
html = exact(html, '<div id="note" role="status"></div>', '<div id="note" role="status"></div>\n<section id="cards" aria-label="Сводные показатели"></section>');
html = exact(html, '<div class="scroll"><table>', '<div class="scroll" role="region" tabindex="0" aria-label="Таблица заявок B2B"><table>');
html = exact(html, '<div class="scroll expense-table" id="expense-table" hidden>', '<div class="scroll expense-table" id="expense-table" role="region" tabindex="0" aria-label="Таблица расходов" hidden>');
html = exact(html, '<div class="scroll"><table><thead id="head">', '<div class="scroll" role="region" tabindex="0" aria-labelledby="title"><table><thead id="head">');
html = exact(html, '<details class="panel directory">', '<details class="panel directory" hidden>');
html = exact(html, '<th scope="col">Действие</th>', '');
html = exact(html, '<form id="expenses-form" class="expense-form">', '<form id="expenses-form" class="expense-form" hidden>');
const budget = `
<details id="budget" class="panel">
  <summary>Бюджет и кассовые разрывы</summary>
  <p id="budget-empty" class="hint">Ожидаем данные бюджета с ПК.</p>
  <div id="budget-body" hidden>
    <p id="budget-date"></p>
    <details id="budget-editor">
      <summary>Редактировать бюджет</summary>
      <form autocomplete="off" novalidate>
        <fieldset class="budget-fields" id="budget-settings"><legend>Параметры прогноза</legend></fieldset>
        <fieldset class="budget-fields" id="budget-month-editor">
          <legend>План на месяц</legend>
          <label>Месяц<select id="budget-month-select"></select></label>
        </fieldset>
        <fieldset class="budget-fields" id="budget-day-editor">
          <legend>Прочие поступления и расходы</legend>
          <label>Дата<input id="budget-day-select" type="date"></label>
        </fieldset>
        <div class="budget-actions">
          <button class="button button-dark" type="submit" disabled>Сохранить бюджет</button>
          <button class="button button-ghost" type="button" id="budget-reset">Вернуть сохранённые</button>
        </div>
        <p id="budget-save-status" role="status"></p>
      </form>
    </details>
    <p role="status"></p>
    <div class="scroll" tabindex="0" role="region" aria-label="Сравнение сценариев">
      <table><thead><tr><th>Показатель</th><th>План</th><th>Прогноз</th><th>С изъятием</th><th>Прогноз − план</th><th>Эффект изъятия</th></tr></thead>
      <tbody id="budget-results"></tbody></table>
    </div>
    <p class="hint">Разрыв возникает при снижении остатка ниже резерва. Для реинвестирования доступен минимальный свободный остаток за весь период. Для расчёта отгрузок укажите долю собственных средств.</p>
    <h3>План и факт по месяцам</h3>
    <div class="scroll" tabindex="0" role="region" aria-label="Поступления по месяцам">
      <table><thead><tr><th>Месяц</th><th>Продажи, план</th><th>Продажи, факт</th><th>Оплаты, план</th><th>Оплаты, факт</th><th>Отсрочка, дней</th><th>Прогноз оплат</th><th>К плану</th></tr></thead>
      <tbody id="budget-months"></tbody></table>
    </div>
    <p id="budget-info" class="hint"></p>
    <p class="hint">Продажи с НДС. Факт оплат включает привязанные платежи по заказам дистрибуции. По открытым долгам действуют сроки 1С. Новые отгрузки считаются на конец месяца. Последний месяц таблицы показан целиком.</p>
  </div>
</details>
`;
html = exact(html, '<details class="panel b2b-orders"', budget + '<details class="panel b2b-orders"');
await fs.writeFile(path.join(root, 'distribution.html'), html.replace(/\r\n/g, '\n').trimEnd() + '\n');
