// N09 위험 확인: 접근 거부, 마지막 재고 동시 주문, 같은 단추 두 번. 화면과 같은 HTTP 요청을 동시에 보내고 격리 DB로 결과를 본다.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { api, people, root, rows, sql, web } from './qa-n09-lib.mjs';

const call = async (cookie, method, path, body, key) => {
  const response = await fetch(`${api}${path}`, { method, headers: { connection: 'close', origin: web, 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...(key ? { 'idempotency-key': key } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: response.status, data };
};
const login = async (who, role, password = people[who].password) => {
  const response = await fetch(`${api}/auth/login`, { method: 'POST', headers: { connection: 'close', origin: web, 'content-type': 'application/json' }, body: JSON.stringify({ email: people[who].email, password, role }) });
  if (!response.ok && who === 'other' && !password.endsWith('-R11')) return login(who, role, `${password}-R11`); // R11에서 바꾼 비밀번호
  assert.ok(response.ok, `login ${who} ${response.status}`); return response.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ');
};
const both = (work) => Promise.all([work(0), work(1)]);
const [admin, sellera, sellerb, customer, other] = await Promise.all([login('admin', 'admin'), login('sellera', 'seller'), login('sellerb', 'seller'), login('customer', 'customer'), login('other', 'customer')]);
const report = {}; const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date());

// 1. 접근 거부: 소유자는 볼 수 있고, 그 밖의 사람은 모두 막힌다
{
  const [own] = rows("SELECT o.id AS order,s.id AS shipment,l.option_id AS option,l.product_id AS product FROM checkout_orders o JOIN shipment_orders s ON s.checkout_order_id=o.id JOIN shipment_order_lines l ON l.shipment_order_id=s.id WHERE l.product_name='햇살 사과' ORDER BY o.created_at LIMIT 1");
  const id = (table) => sql(`SELECT id FROM ${table} LIMIT 1`);
  const evidence = id('support_claim_evidence'), claim = sql(`SELECT claim_id FROM support_claim_evidence WHERE id='${evidence}'`), question = id('support_questions'), review = id('support_reviews'), refund = sql(`SELECT id FROM refund_cases WHERE checkout_order_id='${own.order}' LIMIT 1`);
  const address = sql(`SELECT a.id FROM customer_addresses a JOIN account_identities i ON i.account_id=a.account_id WHERE i.identifier='${people.customer.email}' LIMIT 1`);
  const claimSeller = sql(`SELECT count(*) FROM support_claims c JOIN account_roles r ON r.seller_id=c.seller_id JOIN account_identities i ON i.account_id=r.account_id WHERE c.id='${claim}' AND i.identifier='${people.sellera.email}'`) === '1' ? sellera : sellerb;
  const table = [
    ['customer', 'GET', `/customer/checkout/orders/${own.order}`, customer], ['customer', 'GET', `/customer/checkout/orders/${own.order}/refund-cases`, customer], ['customer', 'GET', `/customer/checkout/orders/${own.order}/refund-cases/${refund}`, customer],
    ['customer', 'GET', `/customer/support/claims/${claim}`, customer], ['customer', 'GET', `/customer/support/claims/${claim}/evidence/${evidence}`, customer], ['customer', 'GET', `/customer/support/questions/${question}`, customer], ['customer', 'GET', `/customer/support/reviews/${review}`, customer], ['customer', 'GET', `/customer/support/confirmations/${own.shipment}/${own.option}`, customer],
    ['seller', 'GET', `/fulfillment/seller/shipments/${own.shipment}`, sellera], ['seller', 'GET', `/seller/support/questions/${question}`, sellera], ['seller', 'GET', `/seller/support/claims/${claim}`, claimSeller], ['seller', 'GET', `/seller/support/claims/${claim}/evidence/${evidence}`, claimSeller],
    ...['/admin/monitoring?from=2026-12-24&to=2026-12-25', '/admin/settlement?from=2026-12-24&to=2026-12-25', '/admin/deletion-requests', '/refunds/admin/cases', `/refunds/admin/cases/${refund}`, '/fulfillment/admin/shipments', `/fulfillment/admin/shipments/${own.shipment}`, '/fulfillment/admin/settings', `/admin/support/claims/${claim}`, `/admin/support/claims/${claim}/evidence/${evidence}`, '/admin/support/questions', '/admin/support/reviews', '/catalog/admin/proposals', '/catalog/admin/stock-requests', '/promotions/admin/campaigns', '/shipping/admin/requests', '/home/admin/draft', '/auth/admin/seller-applications'].map((path) => ['admin', 'GET', path, admin]),
    ['seller', 'GET', '/seller/settlement?from=2026-12-24&to=2026-12-25', sellera], ['seller', 'GET', '/catalog/seller/products', sellera], ['seller', 'GET', '/shipping/seller/requests', sellera],
  ];
  const actors = { anonymous: undefined, admin, sellera, sellerb, customer, other }; let denied = 0;
  for (const [role, method, path, owner] of table) {
    assert.equal((await call(owner, method, path)).status, 200, `owner ${path}`);
    for (const [name, cookie] of Object.entries(actors)) {
      const sameRole = name.startsWith(role) || (role === 'customer' && name === 'other');
      if (cookie === owner || (sameRole && !/[0-9a-f]{8}-/.test(path))) continue; // 같은 역할의 자기 목록은 허용
      const { status } = await call(cookie, method, path); const allowed = name === 'anonymous' ? [401] : sameRole ? [403, 404] : [403];
      assert.ok(allowed.includes(status), `${name} ${path} → ${status}`); denied += 1;
    }
  }
  // 바꾸는 요청도 막힌다
  const counts = "SELECT concat_ws(',',(SELECT count(*) FROM shipment_fulfillment_events),(SELECT count(*) FROM settlement_events),(SELECT count(*) FROM customer_addresses),(SELECT count(*) FROM refund_cases),(SELECT sum(on_hand_quantity) FROM inventory_levels))";
  const before = sql(counts);
  const writes = [['DELETE', `/customer/addresses/${address}`, undefined, [undefined, other, sellera, admin]], ['POST', `/fulfillment/seller/shipments/${own.shipment}/transitions`, { targetStatus: 'PACKING', expectedVersion: 1 }, [undefined, sellerb, customer, admin]], ['POST', `/refunds/admin/cases/${refund}/decision`, { decision: 'reject', reason: 'x', lines: [] }, [undefined, sellera, customer]], ['POST', '/admin/settlement/commissions', { sellerId: randomUUID(), amountWon: 1, occurredAt: new Date().toISOString(), reason: 'x', requestId: randomUUID() }, [undefined, sellera, customer]], ['POST', `/catalog/seller/options/${own.option}/stock`, { quantity: 0 }, [undefined, sellerb, customer, admin]]];
  for (const [method, path, body, who] of writes) for (const cookie of who) { const { status } = await call(cookie, method, path, body, randomUUID()); assert.ok([401, 403, 404].includes(status), `${method} ${path} → ${status}`); denied += 1; }
  assert.equal(sql(counts), before);
  report.denied = denied; console.log('ok access', denied);
}

// 2. 마지막 재고 1개를 두 고객이 동시에
const option = sql("SELECT l.option_id FROM shipment_order_lines l WHERE l.product_name='햇살 사과' LIMIT 1"); const stock = () => rows(`SELECT on_hand_quantity AS hand,sellable_quantity AS sell FROM inventory_levels WHERE option_id='${option}'`)[0];
const buyers = [customer, other];
if (sql("SELECT count(*) FROM checkout_reservations WHERE status='ACTIVE' AND expires_at>now()") === '0') { // 중간에 멈췄으면 만들어 둔 예약에서 잇는다
  for (const buyer of buyers) await call(buyer, 'DELETE', `/customer/cart/items/${option}`); // 앞 실행이 끊겼을 때 남은 것
  assert.equal(sql('SELECT count(*) FROM customer_cart_items'), '0');
  assert.ok((await call(sellera, 'POST', `/catalog/seller/options/${option}/stock`, { quantity: 1 })).status < 300);
  const pending = sql(`SELECT id FROM stock_change_requests WHERE option_id='${option}' AND status='pending'`); if (pending) assert.ok((await call(admin, 'POST', `/catalog/admin/stock-requests/${pending}/approve`)).status < 300);
  await both(async (i) => assert.ok((await call(buyers[i], 'PUT', `/customer/cart/items/${option}`, { quantity: 1 })).status < 300));
  report.reserve = (await both((i) => call(buyers[i], 'POST', '/customer/checkout/reservations', undefined, randomUUID()))).map(({ status }) => status);
  assert.deepEqual([...report.reserve].sort(), [201, 409]); assert.equal(sql("SELECT count(*) FROM checkout_reservations WHERE status='ACTIVE'"), '1'); console.log('ok last one', JSON.stringify(report.reserve));
}
const held = await both((i) => call(buyers[i], 'GET', '/customer/checkout/reservations/active')); const winner = held.findIndex(({ data }) => (data?.reservation ?? data)?.id);
const me = buyers[winner]; const reservation = held[winner].data.reservation ?? held[winner].data;

// 3. 주문·결제·환불을 두 번씩. 동시에 온 둘째 주문 요청은 거절될 수 있지만 주문은 하나이고, 같은 키로 다시 보내면 그 주문을 준다
const [address] = (await call(me, 'GET', '/customer/addresses')).data; const total = reservation.quote.totalWon;
const placed = () => sql(`SELECT id FROM checkout_orders WHERE reservation_id='${reservation.id}'`);
if (!placed()) {
  const orderKey = randomUUID(); const submit = () => call(me, 'POST', '/customer/checkout/orders', { reservationId: reservation.id, addressId: address.id, selections: { shippingCoupons: [] }, expectedPayableWon: total }, orderKey);
  report.order = (await both(submit)).map(({ status }) => status); assert.ok(report.order.includes(201) && report.order.every((status) => [200, 201, 409].includes(status)), JSON.stringify(report.order));
  const again = await submit(); assert.equal(again.status, 200); assert.equal(again.data.id, placed()); console.log('ok order twice', JSON.stringify(report.order));
}
const order = (await call(me, 'GET', `/customer/checkout/orders/${placed()}`)).data;
const events = () => Number(sql('SELECT count(*) FROM settlement_events')); const ledger = events();
const keys = [randomUUID(), randomUUID()]; // 서로 다른 창에서 누른 것과 같다
const paid = await both((i) => call(me, 'POST', `/customer/checkout/orders/${order.id}/payment-attempts`, { testOutcome: 'approve' }, keys[i]));
assert.equal(sql(`SELECT status FROM checkout_orders WHERE id='${order.id}'`), 'PAID'); assert.equal(sql(`SELECT count(*) FROM payment_attempts WHERE checkout_order_id='${order.id}' AND status='APPROVED'`), '1'); assert.deepEqual(stock(), { hand: 0, sell: 0 });
const added = events() - ledger; assert.equal(sql(`SELECT count(*)=count(DISTINCT (kind,shipment_order_id,option_id)) FROM settlement_events WHERE checkout_order_id='${order.id}'`), 't');
assert.equal(sql(`SELECT count(*) FROM customer_cart_items c JOIN customer_addresses a ON a.account_id=c.account_id WHERE a.id='${address.id}'`), '0'); // 둘째 승인은 돈을 두 번 받은 것일 수 있어 관제에 나와야 한다
assert.equal(sql(`SELECT count(*) FROM payment_attempts WHERE checkout_order_id='${order.id}' AND status='REVIEW_REQUIRED'`), '1'); assert.ok(JSON.stringify((await call(admin, 'GET', `/admin/monitoring?from=${day}&to=${day}`)).data.failedPayments ?? (await call(admin, 'GET', `/admin/monitoring?from=${day}&to=${day}`)).data).includes(order.id)); console.log('ok pay twice', JSON.stringify(paid.map(({ status }) => status)), added);
const [shipment] = order.shipments; const input = { shipmentOrderId: shipment.id, lines: [{ optionId: option, quantity: 1 }], reasonCode: 'customer_request', reason: '두 번 누르기' }; const caseKey = randomUUID();
const cases = await both(() => call(me, 'POST', `/customer/checkout/orders/${order.id}/refund-cases`, input, caseKey)); assert.ok(cases.every(({ status }) => status < 300), JSON.stringify(cases)); assert.equal(cases[0].data.id, cases[1].data.id);
const decisions = await both(() => call(admin, 'POST', `/refunds/admin/cases/${cases[0].data.id}/decision`, { decision: 'approve', reason: '미발송 확인', preShipmentConfirmed: true, preShipmentEvidence: 'ADMIN_CONFIRMED_NOT_DISPATCHED', lines: [{ optionId: option, restockMode: 'on_hand_only' }] }, randomUUID()));
const [refund] = rows(`SELECT status,total_refund_won AS won FROM refund_cases WHERE id='${cases[0].data.id}'`); assert.deepEqual(refund, { status: 'REFUNDED', won: total }); assert.deepEqual(stock(), { hand: 1, sell: 0 });
assert.equal(sql(`SELECT coalesce(sum(CASE WHEN kind IN ('sale','shipping_fee') THEN amount_won ELSE -amount_won END),0) FROM settlement_events WHERE checkout_order_id='${order.id}'`), '0'); console.log('ok refund twice', JSON.stringify(decisions.map(({ status }) => status)));
await call(buyers[1 - winner], 'DELETE', `/customer/cart/items/${option}`);
Object.assign(report, { pay: paid.map(({ status }) => status), refund: decisions.map(({ status }) => status), total, stock: stock() });
appendFileSync(`${root}/evidence/results.jsonl`, `${JSON.stringify({ name: 'risk', title: 'access and duplicates', ok: true, seen: report })}\n`); console.log(JSON.stringify(report));
