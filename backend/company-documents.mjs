import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CARD_LIMIT } from './archive-wire.mjs';

export const MAX_CARD_BYTES = CARD_LIMIT;
const MAX_BASE64 = 4 * Math.ceil(MAX_CARD_BYTES / 3);
const idPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const defaultDir = fileURLToPath(new URL('./data/documents/', import.meta.url));
export const cardError = message => Object.assign(new Error(message), { status: 422, extra: { errors: { companyCard: message } } });
const offline = () => Object.assign(new Error('Архив документов временно недоступен. Попробуйте позже.'), { status: 503 });

function formatOf(bytes) {
  if (bytes.length >= 8 && bytes.subarray(0, 5).toString() === '%PDF-') return { extension: 'pdf', type: 'application/pdf' };
  if (bytes.length >= 12 && bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return { extension: 'png', type: 'image/png' };
  if (bytes.length >= 8 && bytes.subarray(0, 3).toString('hex') === 'ffd8ff') return { extension: 'jpg', type: 'image/jpeg' };
  throw cardError('Прикрепите скан карточки в формате PDF, JPG или PNG.');
}

export function decodeCard(value) {
  if (typeof value !== 'string' || !value || value.length > MAX_BASE64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    throw cardError('Выберите файл PDF, JPG или PNG размером до 1 МБ.');
  }
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length > MAX_CARD_BYTES || bytes.toString('base64') !== value) throw cardError('Проверьте файл карточки предприятия. Максимальный размер — 1 МБ.');
  formatOf(bytes);
  return bytes;
}

function localFile(id) {
  if (!idPattern.test(id)) throw new Error('Неверный идентификатор документа');
  const dir = process.env.DOCUMENT_ARCHIVE_DIR || (process.env.REG_DATA_DIR ? path.join(process.env.REG_DATA_DIR, 'documents') : defaultDir);
  return path.join(dir, id);
}

export async function writeLocalDocument(id, bytes) {
  if (bytes.length > MAX_CARD_BYTES) throw cardError('Максимальный размер файла — 1 МБ.');
  formatOf(bytes);
  const file = localFile(id);
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(tmp, bytes, { flag: 'wx', mode: 0o600 });
    // The final path appears only after the bytes have been written in full.
    await fs.link(tmp, file);
  } finally {
    await fs.rm(tmp, { force: true });
  }
}

export async function readLocalDocument(id) {
  try { return await fs.readFile(localFile(id)); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

const usesRemoteArchive = () => Boolean(process.env.S3_BUCKET || process.env.DOCUMENT_ARCHIVE_URL || process.env.DOCUMENT_ARCHIVE_WS_URL);

function archiveConfig() {
  const token = process.env.DOCUMENT_ARCHIVE_TOKEN;
  if (!token || token.length < 32) return null;
  try {
    const base = new URL(process.env.DOCUMENT_ARCHIVE_URL);
    if (base.protocol === 'https:' && !base.username && !base.password && !base.search && !base.hash) return { base, token };
  } catch { /* The archive is not configured. */ }
  return null;
}

export async function companyCardAvailable() {
  if (process.env.DOCUMENT_ARCHIVE_WS_URL) return (await import('./archive-relay.mjs')).archiveOnline();
  return !usesRemoteArchive() || Boolean(archiveConfig());
}

async function archiveRequest(id, method, body) {
  if (process.env.DOCUMENT_ARCHIVE_WS_URL) return (await import('./archive-relay.mjs')).archiveSocketRequest(id, method, body);
  const config = archiveConfig();
  if (!idPattern.test(id) || !config) throw offline();
  const { base, token } = config;
  try {
    const response = await fetch(`${base.href.replace(/\/+$/, '')}/documents/${id}`, {
      method, body, headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/octet-stream' } : {}) },
      redirect: 'error', signal: AbortSignal.timeout(6500)
    });
    if (method === 'GET' && response.status === 404) return null;
    if (!response.ok) throw offline();
    if (method === 'GET') return Buffer.from(await response.arrayBuffer());
  } catch { throw offline(); }
}

export async function saveCompanyCard(encoded) {
  const bytes = decodeCard(encoded);
  const id = randomUUID();
  if (usesRemoteArchive()) await archiveRequest(id, 'PUT', bytes);
  else await writeLocalDocument(id, bytes);
  return { id, size: bytes.length, ...formatOf(bytes) };
}

export async function getCompanyCard(id, inn) {
  const bytes = usesRemoteArchive()
    ? await archiveRequest(id, 'GET') : await readLocalDocument(id);
  if (!bytes) return null;
  const { extension, type } = formatOf(bytes);
  return { name: `Карточка-${inn}.${extension}`, type, data: bytes.toString('base64') };
}
