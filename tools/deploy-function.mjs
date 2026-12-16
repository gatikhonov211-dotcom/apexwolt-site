// Обновление серверной части (Cloud Function apex-api) из git-ревизии.
//   YC_BIN=<путь к yc> node tools/deploy-function.mjs [git-ref=HEAD] [SITE_URL=https://b2b.apexwoltshop.ru]
// Берёт backend/*.mjs, index.js и package*.json из ревизии, создаёт новую версию функции.
// Переменные окружения, секреты Lockbox, сервисный аккаунт, память и таймаут копируются из текущей версии —
// значения секретов скрипт не видит и не печатает.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ref = process.argv[2] || 'HEAD';
const siteUrl = process.argv[3] || 'https://b2b.apexwoltshop.ru';
const YC = process.env.YC_BIN || 'yc';
const FILES = ['index.js', 'api.mjs', 'distribution-overview.mjs', 'company-documents.mjs', 'archive-wire.mjs', 'archive-relay.mjs', 'order-xlsx.mjs', 'order-workbook.cjs', 'xlsx.cjs', 'product-identifiers.json', 'access.mjs', 'auth.mjs', 'dadata.mjs', 'inn.mjs', 'kv.mjs', 'mailer.mjs', 'store.mjs', 'package.json', 'package-lock.json'];

const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'apex-fn-'));
for (const f of FILES) fs.writeFileSync(path.join(stage, f), execFileSync('git', ['-C', root, 'show', `${ref}:backend/${f}`]));

const yc = args => spawnSync(YC, args, { encoding: 'utf8', maxBuffer: 1 << 26 });
const current = yc(['serverless', 'function', 'version', 'get-by-tag', '--function-name', 'apex-api', '--tag', '$latest', '--format', 'json']);
if (current.status) { console.error("Не удалось получить текущую версию функции."); process.exit(1); }
const cur = JSON.parse(current.stdout);
const env = { ...cur.environment, SITE_URL: siteUrl };
const archiveUrl = process.env.APEX_DEPLOY_ARCHIVE_URL;
const archiveSecret = process.env.APEX_DEPLOY_ARCHIVE_SECRET;
const archiveSecretVersion = process.env.APEX_DEPLOY_ARCHIVE_SECRET_VERSION;
const configureArchive = Boolean(archiveUrl || archiveSecret || archiveSecretVersion);
if (configureArchive) {
  if (!archiveUrl || !archiveSecret || !archiveSecretVersion) throw new Error('Укажите URL и версию ключа архива перед развёртыванием.');
  const endpoint = new URL(archiveUrl);
  if (endpoint.protocol !== 'wss:' || !endpoint.hostname.endsWith('.apigw.yandexcloud.net') || endpoint.pathname !== '/archive-receive' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.port) throw new Error('Неверный адрес шлюза архива.');
  env.DOCUMENT_ARCHIVE_WS_URL = endpoint.href;
  delete env.DOCUMENT_ARCHIVE_TOKEN;
}
const admins = env.ADMIN_EMAILS === undefined ? env.MANAGER_EMAILS : env.ADMIN_EMAILS;
if (!String(admins || "").trim()) { console.error("Публикация остановлена: не заданы управляющие аккаунты."); process.exit(1); }
const distributionOwner = process.env.APEX_DEPLOY_DISTRIBUTION_OWNER?.trim().toLowerCase();
if (distributionOwner) {
  const permitted = String(admins).split(',').map(email => email.trim().toLowerCase());
  if (!permitted.includes(distributionOwner)) throw new Error('Владелец дашборда должен быть действующим администратором.');
  env.DISTRIBUTION_ADMIN_EMAIL = distributionOwner;
}
const args = ['serverless', 'function', 'version', 'create', '--function-name', 'apex-api', '--runtime', cur.runtime, '--entrypoint', cur.entrypoint,
  '--memory', `${Math.round(Number(cur.resources.memory) / 1048576)}m`, '--execution-timeout', cur.execution_timeout,
  '--service-account-id', cur.service_account_id, '--source-path', stage, '--format', 'json'];
// Значения с запятыми (ALLOWED_ORIGINS, MANAGER_EMAILS) — в кавычках, как CSV.
for (const [k, v] of Object.entries(env)) args.push('--environment', `"${`${k}=${v}`.replace(/"/g, '""')}"`);
const syncSecret = process.env.APEX_DEPLOY_DISTRIBUTION_SYNC_SECRET_ID;
const syncVersion = process.env.APEX_DEPLOY_DISTRIBUTION_SYNC_SECRET_VERSION;
if (Boolean(syncSecret) !== Boolean(syncVersion)) throw new Error('Укажите секрет синхронизации и его версию.');
const secrets = (cur.secrets || []).filter(s =>
  (!configureArchive || s.environment_variable !== 'DOCUMENT_ARCHIVE_TOKEN') &&
  (!syncSecret || s.environment_variable !== 'DISTRIBUTION_SYNC_SECRET'));
if (syncSecret) secrets.push({ environment_variable: 'DISTRIBUTION_SYNC_SECRET', id: syncSecret, version_id: syncVersion, key: 'sync-key' });
if (configureArchive) secrets.push({ environment_variable: 'DOCUMENT_ARCHIVE_TOKEN', id: archiveSecret, version_id: archiveSecretVersion, key: 'archive-master' });
for (const s of secrets) args.push('--secret', `environment-variable=${s.environment_variable},id=${s.id},version-id=${s.version_id},key=${s.key}`);
const r = yc(args);
if (path.dirname(path.resolve(stage)) !== path.resolve(os.tmpdir()) || !path.basename(stage).startsWith("apex-fn-")) throw new Error("Неверная папка сборки");
fs.rmSync(stage, { recursive: true, force: true });
if (r.status) { console.error(r.stderr.split('\n').slice(-5).join('\n')); process.exit(1); }
const v = JSON.parse(r.stdout);
console.log(`apex-api: версия ${v.id} (${v.status}) из ${ref}`);
