import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { startReservationRequest } from '../app/cart/page.tsx';

const root = fileURLToPath(new URL('../', import.meta.url));

function sources(folder) {
  return readdirSync(join(root, folder), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name));
}

// 브라우저는 https나 localhost가 아닌 주소에서 randomUUID를 제공하지 않는다.
test('stock reservation still sends a valid request ID on a plain HTTP address', async (t) => {
  const original = globalThis.crypto.randomUUID;
  Object.defineProperty(globalThis.crypto, 'randomUUID', { value: undefined, configurable: true, writable: true });
  t.after(() => Object.defineProperty(globalThis.crypto, 'randomUUID',
    { value: original, configurable: true, writable: true }));
  const saved = new Map();
  const storage = { getItem: (name) => saved.get(name) ?? null,
    setItem: (name, value) => saved.set(name, value), removeItem: (name) => saved.delete(name) };
  const sent = [];
  const send = async (_url, init) => {
    sent.push(init.headers['idempotency-key']);
    return Response.json({}, { status: sent.length === 1 ? 503 : 409 });
  };
  await assert.rejects(startReservationRequest('http://api.test', storage, send), /다시 눌러 확인/);
  assert.deepEqual(await startReservationRequest('http://api.test', storage, send), { kind: 'conflict' });
  assert.match(sent[0], /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(sent[1], sent[0]);
});

test('no web screen depends on the HTTPS-only randomUUID', () => {
  const found = ['app', 'components', 'lib'].flatMap(sources)
    .filter((file) => /crypto\.randomUUID/.test(readFileSync(file, 'utf8')))
    .map((file) => relative(root, file));
  assert.deepEqual(found, []);
});
