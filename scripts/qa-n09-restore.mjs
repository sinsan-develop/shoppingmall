// N09 복원 확인: 원래 서버와 백업을 복원한 서버에 같은 사람이 로그인해 같은 자료를 받는지 견준다.
import assert from 'node:assert/strict';
import { people, rows, web } from './qa-n09-lib.mjs';
const bases = ['http://127.0.0.1:9092', 'http://127.0.0.1:9093'];
const send = (url, init = {}) => fetch(url, { ...init, headers: { connection: 'close', origin: web, 'content-type': 'application/json', ...init.headers } });
const orders = rows("SELECT id FROM checkout_orders WHERE status='PAID'").map(({ id }) => id); const range = 'from=2026-12-24&to=2026-12-25'; let compared = 0;
const plan = { customer: ['customer', ['/customer/checkout/orders?status=PAID&limit=20', '/customer/addresses', '/customer/support/claims', '/customer/support/questions', ...orders.map((id) => `/customer/checkout/orders/${id}`)]], sellera: ['seller', [`/seller/settlement?${range}`, '/catalog/seller/products', '/fulfillment/seller/shipments']], sellerb: ['seller', [`/seller/settlement?${range}`, '/fulfillment/seller/shipments']], admin: ['admin', [`/admin/settlement?${range}`, '/refunds/admin/cases', '/admin/deletion-requests', '/promotions/admin/campaigns']] };
for (const [who, [role, paths]] of Object.entries(plan)) {
  const cookies = await Promise.all(bases.map(async (base) => { const response = await send(`${base}/auth/login`, { method: 'POST', body: JSON.stringify({ email: people[who].email, password: people[who].password, role }) }); assert.ok(response.ok, `${who} signs in at ${base}`); return response.headers.getSetCookie().map((value) => value.split(';')[0]).join('; '); }));
  for (const path of paths) {
    const [left, right] = await Promise.all(bases.map(async (base, i) => { const response = await send(`${base}${path}`, { headers: { cookie: cookies[i] } }); return { status: response.status, text: await response.text() }; }));
    assert.deepEqual(right, left, path); if (!path.includes('/orders/')) assert.equal(left.status, 200, path); compared += 1;
  }
}
console.log(JSON.stringify({ people: Object.keys(plan).length, compared, orders: orders.length }));
