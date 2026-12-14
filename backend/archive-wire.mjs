import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const CARD_LIMIT = 1024 * 1024;
export const SOCKET_PAYLOAD = 96 * 1024;
const CHUNK_BYTES = 64 * 1024;
const SEALED_LIMIT = CARD_LIMIT + 28;
export const MAX_CHUNKS = Math.ceil(SEALED_LIMIT / CHUNK_BYTES);
export const documentId = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
export const connectionId = value => typeof value === 'string' && /^[\w.-]{1,50}$/.test(value);

export function archiveKey(master, purpose) {
  return createHmac('sha256', master).update('apex-document-archive/v1/' + purpose).digest();
}

export function secureEqual(a, b) {
  return typeof a === 'string' && typeof b === 'string' && a.length === b.length &&
    Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

export function signTransfer(key, job) {
  const payload = Buffer.from(JSON.stringify(job)).toString('base64url');
  const signature = createHmac('sha256', key).update(payload).digest('base64url');
  return payload + '.' + signature;
}

export function transferJob(key, ticket) {
  if (typeof ticket !== 'string' || !/^[\w-]{1,600}\.[\w-]{43}$/.test(ticket)) return null;
  const [payload, signature] = ticket.split('.');
  if (!secureEqual(signature, createHmac('sha256', key).update(payload).digest('base64url'))) return null;
  try {
    const job = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    const remaining = job.expires - Date.now();
    if (!documentId(job.id) || !documentId(job.request) || !connectionId(job.agent) || !connectionId(job.receiver) ||
        !['GET', 'PUT'].includes(job.method) || !Number.isSafeInteger(job.expires) || remaining <= 0 || remaining > 30_000) return null;
    return job;
  } catch { return null; }
}

export function encryptTransfer(key, ticket, bytes) {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > CARD_LIMIT) throw new Error('Invalid archive payload');
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(ticket));
  const content = Buffer.concat([cipher.update(bytes), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), content]);
}

export function decryptTransfer(key, ticket, value) {
  if (value.length < 29 || value.length > SEALED_LIMIT) throw new Error('Invalid archive payload');
  const decipher = createDecipheriv('aes-256-gcm', key, value.subarray(0, 12));
  decipher.setAAD(Buffer.from(ticket));
  decipher.setAuthTag(value.subarray(12, 28));
  return Buffer.concat([decipher.update(value.subarray(28)), decipher.final()]);
}

export function archiveFrames(ticket, bytes) {
  const count = Math.ceil(bytes.length / CHUNK_BYTES);
  const pieces = [];
  for (let i = 0; i < count; i++) {
    const data = bytes.subarray(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES).toString('base64');
    pieces.push({ ticket, count, index: i, data });
  }
  return pieces;
}

export function validFrame(frame) {
  return Number.isInteger(frame.count) && frame.count >= 1 && frame.count <= MAX_CHUNKS &&
    Number.isInteger(frame.index) && frame.index >= 0 && frame.index < frame.count &&
    typeof frame.data === 'string' && frame.data.length > 0 && frame.data.length <= 4 * Math.ceil(CHUNK_BYTES / 3);
}

export class TransferBuffer {
  #parts = new Map();
  #count;
  #length = 0;

  add(frame) {
    if (!validFrame(frame) || (this.#count && frame.count !== this.#count)) throw new Error('Invalid archive chunk');
    if (this.#parts.has(frame.index)) return null;
    const bytes = Buffer.from(frame.data, 'base64');
    if (!bytes.length || bytes.length > CHUNK_BYTES || bytes.toString('base64') !== frame.data ||
        this.#length + bytes.length > SEALED_LIMIT) throw new Error('Invalid archive chunk');
    this.#count = frame.count;
    this.#length += bytes.length;
    this.#parts.set(frame.index, bytes);
    if (this.#parts.size !== this.#count) return null;
    return Buffer.concat(Array.from({ length: this.#count }, (_, i) => this.#parts.get(i)), this.#length);
  }
}
