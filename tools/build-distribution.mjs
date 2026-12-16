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

let html = await fs.readFile(path.join(source, 'index.html'), 'utf8');
html = exact(html, '<html lang="ru">', '<html lang="ru" data-distribution="online">');
html = exact(html, '<title>', '<meta name="robots" content="noindex, nofollow"><meta name="referrer" content="no-referrer"><title>');
html = exact(html, '<script src="b2b.js" defer></script>',
  '<script src="assets/js/config.js?v=' + hashes.get('config.js') + '" defer></script>' +
  '<script src="assets/js/auth.js?v=' + hashes.get('auth.js') + '" defer></script><script src="online.js" defer></script>');
html = html.replace(/(href|src)="([\w.-]+\.(?:m?js|css))"/g,
  (tag, attribute, file) => hashes.has(file) ? attribute + '="' + assetPath + file + '?v=' + hashes.get(file) + '"' : tag);
html = exact(html, '<div id="date"></div>', '<div id="date"></div><div id="dashboard-cloud-date" class="hint" role="status"></div>');
html = exact(html, '<details class="panel directory">', '<details class="panel directory" hidden>');
html = exact(html, '<th scope="col">Действие</th>', '');
html = exact(html, '<form id="expenses-form" class="expense-form">', '<form id="expenses-form" class="expense-form" hidden>');
html = exact(html, 'Откройте дашборд из кабинета администратора.', 'Войдите под аккаунтом владельца APEXWOLT.');
html = exact(html, '<div class="word"><b>Д</b> Дистрибуция</div>',
  '<div class="word"><b>Д</b> Дистрибуция</div><a href="admin.html" class="dashboard-admin">В админку</a>');
await fs.writeFile(path.join(root, 'distribution.html'), html.replace(/\r\n/g, '\n').trimEnd() + '\n');
