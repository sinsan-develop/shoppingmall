// 시험 전용: 에뮬레이터와 격리 API 사이에서 지정한 경로(기본: 환불 요청)만 골라 실패시킨다. 루프백에서만 연다.
import http from 'node:http';

const state = { mode: '', path: '/refund-cases', posts: [] };
http.createServer((request, reply) => {
  const url = new URL(request.url, 'http://127.0.0.1');
  if (url.pathname === '/__qa') {
    if (url.searchParams.has('mode')) state.mode = url.searchParams.get('mode');
    if (url.searchParams.has('path')) { state.path = url.searchParams.get('path'); state.posts = []; }
    reply.end(JSON.stringify(state)); return;
  }
  const selected = url.pathname.endsWith(state.path);
  const chunks = [];
  request.on('data', (chunk) => chunks.push(chunk));
  request.on('end', () => {
    const sent = Buffer.concat(chunks);
    if (selected && request.method === 'POST') state.posts.push({ mode: state.mode, attempt: request.headers['idempotency-key'],
      body: request.headers['content-type'] === 'application/json' ? JSON.parse(sent.toString('utf8')) : { bytes: sent.length } });
    if (selected && /^\d+$/.test(state.mode)) { reply.writeHead(Number(state.mode), { 'content-type': 'application/json' }); reply.end('{}'); return; }
    const upstream = http.request({ host: '127.0.0.1', port: 9092, path: request.url, method: request.method,
      headers: { ...request.headers, host: '127.0.0.1:9092', connection: 'close' } }, (response) => {
      // 서버는 처리했지만 앱은 응답을 받지 못하는 상황
      if (selected && request.method !== 'GET' && state.mode === 'lost') { response.resume(); request.socket.destroy(); return; }
      reply.writeHead(response.statusCode, response.headers); response.pipe(reply);
    });
    upstream.on('error', () => request.socket.destroy());
    upstream.end(sent);
  });
}).listen(9095, '127.0.0.1', () => console.log('PROXY_READY'));
