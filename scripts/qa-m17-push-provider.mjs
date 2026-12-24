// 시험 전용: Expo 발송 서버 대신 요청을 기록하고 성공으로 답한다. 루프백에서만 연다. 토큰은 기록하지 않는다.
import http from 'node:http';

const seen = [];
http.createServer((request, reply) => {
  const chunks = [];
  request.on('data', (chunk) => chunks.push(chunk));
  request.on('end', () => {
    if (request.url === '/__qa') { reply.end(JSON.stringify(seen)); return; }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const send = request.url.startsWith('/--/api/v2/push/send');
    const from = seen.length;
    seen.push(send ? { send: [body].flat().map(({ to, ...message }) => ({ ...message, expoToken: /^ExponentPushToken\[/.test(to) })) } : { receipts: body.ids.length });
    reply.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: send
      ? [body].flat().map((_, index) => ({ status: 'ok', id: `ticket-${from}-${index}` }))
      : Object.fromEntries(body.ids.map((id) => [id, { status: 'ok' }])) }));
  });
}).listen(9094, '127.0.0.1', () => console.log('PROVIDER_READY'));
