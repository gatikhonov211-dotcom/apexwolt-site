import path from 'node:path';
import { stat } from 'node:fs/promises';
import WebSocket from 'ws';
import { readLocalDocument, writeLocalDocument } from './company-documents.mjs';
import { archiveFrames, connectionId, decryptTransfer, encryptTransfer, SOCKET_PAYLOAD,
  TransferBuffer, transferJob } from './archive-wire.mjs';

const endpoint = new URL(process.env.APEX_ARCHIVE_AGENT_URL);
const agentCredential = process.env.APEX_ARCHIVE_AGENT_AUTH;
const ticketKey = readKey('APEX_ARCHIVE_TICKET_KEY');
const transport = readKey('APEX_ARCHIVE_TRANSFER_KEY');
if (endpoint.protocol !== 'wss:' || !endpoint.hostname.endsWith('.apigw.yandexcloud.net') || endpoint.pathname !== '/archive-agent' ||
    endpoint.username || endpoint.password || endpoint.port || endpoint.search || endpoint.hash || !/^[\w-]{43}$/.test(agentCredential || '')) {
  throw new Error('Неверные параметры защищённого соединения архива.');
}
const archiveDir = process.env.DOCUMENT_ARCHIVE_DIR;
if (!archiveDir || !path.isAbsolute(archiveDir) || !(await stat(archiveDir)).isDirectory()) throw new Error('Папка архива недоступна.');

function readKey(name) {
  const candidate = process.env[name] || '';
  if (!/^[\w-]{43}$/.test(candidate)) throw new Error('Не настроены ключи связи с архивом.');
  return Buffer.from(candidate, 'base64url');
}

const responseUrl = new URL('/archive-response', 'https://' + endpoint.host);

async function respond(agent, ticket, result) {
  const response = await fetch(responseUrl, {
    method: 'POST', headers: { 'x-apex-archive-auth': agentCredential, 'Content-Type': 'application/json' },
    body: JSON.stringify({ agent, ticket, ...result }), redirect: 'error', signal: AbortSignal.timeout(10_000)
  });
  if (!response.ok) throw new Error('Cloud archive link did not confirm delivery.');
}

let retryDelay = 1000;
let active;
let retry;
let stopping = false;

function connect() {
  const socket = new WebSocket(endpoint, {
    headers: { 'x-apex-archive-auth': agentCredential }, handshakeTimeout: 7000,
    maxPayload: SOCKET_PAYLOAD, perMessageDeflate: false, followRedirects: false
  });
  active = socket;
  const transfers = new Map();
  let agentId;
  let heartbeat;
  let renew;
  let confirmed = true;

  socket.on('upgrade', response => { agentId = response.headers['x-yc-apigateway-websocket-connection-id']; });
  socket.on('open', () => {
    if (!connectionId(agentId)) return socket.terminate();
    retryDelay = 1000;
    console.log('Архив подключён к шлюзу.');
    renew = setTimeout(() => socket.close(), 58 * 60_000);
    heartbeat = setInterval(() => {
      if (!confirmed) return socket.terminate();
      confirmed = false;
      socket.ping();
    }, 2 * 60_000);
  });
  socket.on('pong', () => { confirmed = true; });
  socket.on('error', () => { /* The close handler reconnects. */ });
  socket.on('close', () => {
    clearInterval(heartbeat);
    clearTimeout(renew);
    if (stopping) return;
    if (confirmed && agentId) console.log('Соединение закрыто. Выполняется переподключение.');
    retry = setTimeout(connect, retryDelay);
    retryDelay = Math.min(retryDelay * 2, 30_000);
  });

  socket.on('message', async raw => {
    let frame;
    try { frame = JSON.parse(raw.toString('utf8')); } catch { return; }
    const ticket = frame?.ticket;
    const job = transferJob(ticketKey, ticket);
    if (!job || job.agent !== agentId) return;
    for (const [key, entry] of transfers) if (entry.expires <= Date.now()) transfers.delete(key);
    let entry = transfers.get(job.request);
    try {
      if (entry?.started) return;
      if (!entry) {
        if (transfers.size >= 24) throw new Error('Архив занят.');
        entry = { expires: job.expires, reader: job.method === 'PUT' ? new TransferBuffer() : null };
        transfers.set(job.request, entry);
      }
      if (job.method === 'GET') {
        entry.started = true;
        const bytes = await readLocalDocument(job.id);
        if (!bytes) { await respond(agentId, ticket, { status: 'missing' }); return; }
        const frames = archiveFrames(ticket, encryptTransfer(transport, ticket, bytes));
        await respond(agentId, ticket, { frames });
      } else {
        const encrypted = entry.reader.add(frame);
        if (!encrypted) return;
        entry.started = true;
        const bytes = decryptTransfer(transport, ticket, encrypted);
        try { await writeLocalDocument(job.id, bytes); }
        catch (error) { if (error.code !== 'EEXIST' || !(await readLocalDocument(job.id))?.equals(bytes)) throw error; }
        await respond(agentId, ticket, { status: 'saved' });
      }
    } catch {
      if (entry) entry.started = true;
      if (socket.readyState === WebSocket.OPEN) {
        await respond(agentId, ticket, { status: 'error' }).catch(() => {});
      }
    }
  });
}

function stop() {
  stopping = true;
  clearTimeout(retry);
  active?.terminate();
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
connect();
