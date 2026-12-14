import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { getJson, putJson, iamToken } from './kv.mjs';
import { archiveKey, archiveFrames, connectionId, decryptTransfer, documentId, encryptTransfer, secureEqual,
  signTransfer, SOCKET_PAYLOAD, TransferBuffer, transferJob, validFrame } from './archive-wire.mjs';

const CONNECTIONS = 'https://apigateway-connections.api.cloud.yandex.net/apigateways/websocket/v1/connections/';
const AGENT = 'archive/agent.json';
const AUTH_HEADER = 'x-apex-archive-auth';
const AWAIT_MS = 15_000;
const unavailable = () => Object.assign(new Error('Архив на ПК недоступен. Попробуйте позже или отправьте заявку без скана.'), { status: 503 });

export function relayConfigured() {
  if ((process.env.DOCUMENT_ARCHIVE_TOKEN || '').length < 32) return false;
  try {
    const url = new URL(process.env.DOCUMENT_ARCHIVE_WS_URL);
    return url.protocol === 'wss:' && url.hostname.endsWith('.apigw.yandexcloud.net') && url.pathname === '/archive-receive' &&
      !url.username && !url.password && !url.port && !url.search && !url.hash;
  } catch { return false; }
}

const credential = role => archiveKey(process.env.DOCUMENT_ARCHIVE_TOKEN, role).toString('base64url');
const keys = () => ({
  ticket: archiveKey(process.env.DOCUMENT_ARCHIVE_TOKEN, 'ticket'),
  transport: archiveKey(process.env.DOCUMENT_ARCHIVE_TOKEN, 'transport')
});
const reply = (statusCode, body = '') => ({ statusCode, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body });

async function socketApi(id, suffix = '', body) {
  if (!connectionId(id)) throw unavailable();
  return fetch(CONNECTIONS + encodeURIComponent(id) + suffix, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + await iamToken(), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body, signal: AbortSignal.timeout(4500), redirect: 'error'
  });
}

async function sendFrame(id, frame) {
  const data = Buffer.from(JSON.stringify(frame)).toString('base64');
  const response = await socketApi(id, ':send', JSON.stringify({ type: 'TEXT', data }));
  if (!response.ok) throw unavailable();
}

export async function archiveOnline() {
  if (!relayConfigured()) return false;
  try {
    const agent = await getJson(AGENT);
    if (!agent || Date.now() - agent.since > 61 * 60_000) return false;
    return (await socketApi(agent.id)).ok;
  } catch { return false; }
}

export async function archiveSocketEvent(event) {
  if (!relayConfigured()) return reply(503);
  const context = event.requestContext || {};
  const id = context.connectionId;
  if (!connectionId(id)) return reply(400);
  const role = context.apiGateway?.operationContext?.archiveRole;
  if (role !== 'agent' && role !== 'receiver') return reply(403);

  if (context.eventType === 'CONNECT') {
    const auth = Object.entries(event.headers || {}).find(([key]) => key.toLowerCase() === AUTH_HEADER)?.[1];
    if (!secureEqual(auth, credential(role))) return reply(401);
    if (role === 'agent') await putJson(AGENT, { id, since: Date.now() });
    return reply(200);
  }
  if (role !== 'agent' || context.eventType !== 'MESSAGE') return reply(403);
  if (event.isBase64Encoded || typeof event.body !== 'string' || Buffer.byteLength(event.body) > SOCKET_PAYLOAD) return reply(400);
  try {
    const frame = JSON.parse(event.body);
    const job = transferJob(keys().ticket, frame?.ticket);
    if (!job || job.agent !== id) return reply(403);
    const status = frame.status;
    if (status === undefined ? job.method !== 'GET' || !validFrame(frame) :
        !(status === 'error' || (status === 'saved' && job.method === 'PUT') || (status === 'missing' && job.method === 'GET'))) return reply(400);
    const content = status ? { ticket: frame.ticket, status } : { ticket: frame.ticket, count: frame.count, index: frame.index, data: frame.data };
    await sendFrame(job.receiver, content);
    return reply(204);
  } catch { return reply(502); }
}

export async function archiveSocketRequest(id, method, bytes) {
  if (!relayConfigured() || !documentId(id)) throw unavailable();
  const agent = await getJson(AGENT).catch(() => null);
  if (!agent || !connectionId(agent.id) || Date.now() - agent.since > 61 * 60_000) throw unavailable();
  const { ticket: signingKey, transport } = keys();
  const socket = new WebSocket(process.env.DOCUMENT_ARCHIVE_WS_URL, {
    headers: { [AUTH_HEADER]: credential('receiver') }, handshakeTimeout: 4500,
    maxPayload: SOCKET_PAYLOAD, perMessageDeflate: false, followRedirects: false
  });
  let receiver;
  let ticket;
  const reader = new TransferBuffer();

  return new Promise((resolve, reject) => {
    let finished = false;
    const timer = setTimeout(() => done(unavailable()), AWAIT_MS);
    function done(error, data) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      socket.terminate();
      if (error) reject(error);
      else resolve(data);
    }
    socket.on('upgrade', response => { receiver = response.headers['x-yc-apigateway-websocket-connection-id']; });
    socket.on('close', () => done(unavailable()));
    socket.on('error', () => done(unavailable()));
    socket.on('open', async () => {
      if (!connectionId(receiver)) return done(unavailable());
      ticket = signTransfer(signingKey, { request: randomUUID(), agent: agent.id, receiver, id, method, expires: Date.now() + AWAIT_MS });
      try {
        const frames = method === 'GET' ? [{ ticket }] : archiveFrames(ticket, encryptTransfer(transport, ticket, bytes));
        for (let i = 0; i < frames.length && !finished; i += 6) {
          await Promise.all(frames.slice(i, i + 6).map(frame => sendFrame(agent.id, frame)));
        }
      } catch { done(unavailable()); }
    });
    socket.on('message', raw => {
      if (!ticket || finished) return;
      try {
        const frame = JSON.parse(raw.toString('utf8'));
        if (frame.ticket !== ticket) return;
        if (frame.status === 'saved' && method === 'PUT') return done(null, undefined);
        if (frame.status === 'missing' && method === 'GET') return done(null, null);
        if (frame.status) return done(unavailable());
        if (method === 'GET') {
          const data = reader.add(frame);
          if (data) done(null, decryptTransfer(transport, ticket, data));
        }
      } catch { done(unavailable()); }
    });
  });
}
