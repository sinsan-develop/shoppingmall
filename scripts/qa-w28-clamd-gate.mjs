// QA 전용 clamd 관문: 장애·감염 응답을 재현하고, ok일 때는 실제 clamd(CLAMD_UPSTREAM_PORT)로 전달한다.
import { createServer as tcp, connect } from 'node:net';
import { createServer as http } from 'node:http';

let mode = 'down';
const upstream = Number(process.env.CLAMD_UPSTREAM_PORT ?? 0);
const counts = { down: 0, found: 0, ok: 0 };
tcp((socket) => {
  socket.on('error', () => {});
  counts[mode] += 1;
  if (mode === 'down') { socket.destroy(); return; }
  if (mode === 'ok' && upstream) {
    const real = connect(upstream, '127.0.0.1');
    real.on('error', () => socket.destroy());
    socket.pipe(real).pipe(socket);
    return;
  }
  const verdict = mode === 'ok' ? 'stream: OK\0' : 'stream: QA-Test-Signature FOUND\0';
  let tail = Buffer.alloc(0);
  socket.on('data', (chunk) => {
    tail = Buffer.concat([tail, chunk]).subarray(-4);
    if (tail.length === 4 && tail.readUInt32BE() === 0) socket.end(verdict);
  });
}).listen(3310, '127.0.0.1');
http((request, response) => {
  const next = request.url.slice(1);
  if (request.method === 'POST' && next in counts) mode = next;
  response.setHeader('content-type', 'application/json');
  response.end(JSON.stringify({ mode, counts, realScanner: Boolean(upstream) }));
}).listen(9093, '127.0.0.1');
