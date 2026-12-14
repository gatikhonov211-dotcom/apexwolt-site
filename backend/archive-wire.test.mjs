import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { archiveKey, archiveFrames, CARD_LIMIT, decryptTransfer, encryptTransfer, signTransfer, SOCKET_PAYLOAD, TransferBuffer, transferJob } from './archive-wire.mjs';

test('Шифрованный архив: карточка максимального размера передаётся частями и собирается в исходный файл', () => {
  const master = randomBytes(32);
  const signer = archiveKey(master, 'ticket');
  const channel = archiveKey(master, 'transport');
  const job = { id: randomUUID(), request: randomUUID(), agent: 'agent-1', receiver: 'receiver-1', method: 'PUT', expires: Date.now() + 10_000 };
  const ticket = signTransfer(signer, job);
  assert.deepEqual(transferJob(signer, ticket), job);
  assert.equal(transferJob(archiveKey(master, 'agent'), ticket), null);
  assert.equal(transferJob(signer, signTransfer(signer, { ...job, expires: Date.now() - 1000 })), null);

  const file = randomBytes(CARD_LIMIT);
  const encrypted = encryptTransfer(channel, ticket, file);
  const frames = archiveFrames(ticket, encrypted);
  assert.ok(frames.every(frame => Buffer.byteLength(JSON.stringify(frame)) < SOCKET_PAYLOAD));
  const receiver = new TransferBuffer();
  const partial = frames.slice(1).reverse();
  for (const frame of [...partial, partial[0]]) assert.equal(receiver.add(frame), null);
  const received = receiver.add(frames[0]);
  assert.ok(received);
  assert.deepEqual(decryptTransfer(channel, ticket, received), file);
  assert.throws(() => decryptTransfer(channel, ticket + 'a', received));
  received[received.length - 1] ^= 1;
  assert.throws(() => decryptTransfer(channel, ticket, received));
});
