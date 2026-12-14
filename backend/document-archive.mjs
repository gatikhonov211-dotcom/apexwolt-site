// Local archive. Bind to loopback and connect the site through an authenticated HTTPS proxy.
import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { MAX_CARD_BYTES, readLocalDocument, writeLocalDocument } from './company-documents.mjs';

const token = process.env.DOCUMENT_ARCHIVE_TOKEN;
const dir = process.env.DOCUMENT_ARCHIVE_DIR;
if (!token || token.length < 32 || !dir || !path.isAbsolute(dir)) {
  throw new Error('Задайте DOCUMENT_ARCHIVE_TOKEN и абсолютный путь DOCUMENT_ARCHIVE_DIR.');
}
const expected = Buffer.from(`Bearer ${token}`);
const port = Number(process.env.DOCUMENT_ARCHIVE_PORT || 8789);
http.createServer({ requestTimeout: 10_000 }, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const provided = Buffer.from(req.headers.authorization || '');
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) return res.writeHead(401).end();
  const match = /^\/documents\/([a-f0-9-]{36})$/.exec(req.url);
  if (!match || !['GET', 'PUT'].includes(req.method)) return res.writeHead(404).end();
  try {
    if (req.method === 'GET') {
      const bytes = await readLocalDocument(match[1]);
      if (!bytes) return res.writeHead(404).end();
      return res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': bytes.length }).end(bytes);
    }
    let size = 0;
    const chunks = [];
    for await (const bytes of req.iterator({ destroyOnReturn: false })) {
      size += bytes.length;
      if (size > MAX_CARD_BYTES) return res.writeHead(413, { Connection: 'close' }).end();
      chunks.push(bytes);
    }
    await writeLocalDocument(match[1], Buffer.concat(chunks));
    res.writeHead(201).end();
  } catch (error) {
    res.writeHead(error.code === 'EEXIST' ? 409 : error.status === 422 ? 422 : 500).end();
  }
}).listen(port, '127.0.0.1', () => console.log(`Архив документов: 127.0.0.1:${port}`));
