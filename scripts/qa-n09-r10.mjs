// R10·R11: 관제, 정산 조회·완료, 비밀번호 찾기, 탈퇴 요청
import assert from 'node:assert/strict';
import { mail, mailCount, open, people, rows, run, sql } from './qa-n09-lib.mjs';
const { ui } = await open('N09 rehearsal');
/** 원장의 판매자별 합계. 늘리는 항목에서 줄이는 항목을 뺀 순액이다. */
const ledger = () => rows(`SELECT seller_name AS name,sum(CASE WHEN kind IN ('sale','shipping_fee') THEN amount_won ELSE -amount_won END)::int AS net,count(*)::int AS n FROM settlement_events GROUP BY 1 ORDER BY 1`);
/** 결제한 돈에서 실제로 실행된 환불을 뺀다. 클레임 환불도 환불 실행 기록에 한 번만 남는다. */
const paid = () => Number(sql("SELECT (SELECT sum(payable_won) FROM checkout_orders WHERE status='PAID')-(SELECT coalesce(sum(requested_won),0) FROM refund_attempts WHERE status='SUCCEEDED')"));
const loaded = () => ui.page.waitForFunction(() => document.body && !document.body.innerText.includes('불러오는 중') && document.body.innerText.includes('PDF로 저장'), null, { timeout: 30000 });
await run('r10', ui, {
  'R10a monitoring matches the database': async () => {
    await ui.login('admin', '운영자'); await ui.menu('관리자 관제'); await ui.says('요약'); await ui.says('주문 생성'); await ui.shot('r10-monitoring');
    const expected = rows("SELECT count(*)::int AS n FROM checkout_orders")[0].n; await ui.says(`주문 생성 ${expected}건`);
    const goods = Number(sql("SELECT sum(l.goods_payable_won) FROM shipment_order_lines l JOIN shipment_orders s ON s.id=l.shipment_order_id JOIN checkout_orders o ON o.id=s.checkout_order_id WHERE o.status='PAID'"));
    const line = (await ui.body()).match(/상품매출 ([\d,]+)원/)[1]; return { expected, goods, shown: line };
  },
  'R10b admin settlement matches payments minus refunds': async () => {
    await ui.login('admin', '운영자'); await ui.menu('정산 자료·완료'); await loaded(); const text = await ui.body(); await ui.shot('r10-settlement');
    const sums = ledger(); assert.equal(sums.reduce((total, row) => total + row.net, 0) , paid(), 'ledger equals payments minus refunds');
    // 화면의 표를 판매자·항목별로 더해 원장과 견준다
    const shown = await ui.page.evaluate(() => { const sum = {}; for (const row of document.querySelectorAll('table tbody tr')) { const cells = [...row.children].map((node) => node.innerText.trim()); const seller = row.closest('section')?.querySelector('h2,h3')?.firstChild?.textContent.trim(); const key = `${seller} ${cells[row.closest('.settlement-late') ? 3 : 2]}`; if (/원$/.test(cells.at(-1))) sum[key] = (sum[key] ?? 0) + Number(cells.at(-1).replace(/[^\d]/g, '')); } return sum; });
    const names = { sale: '상품 매출', goods_discount: '상품 할인', shipping_fee: '배송비', goods_refund: '상품 환불', shipping_refund: '배송비 환불' };
    const expected = Object.fromEntries(rows('SELECT seller_name AS name,kind,sum(amount_won)::int AS won FROM settlement_events GROUP BY 1,2').map(({ name, kind, won }) => [`${name} ${names[kind]}`, won]));
    assert.deepEqual(shown, expected); assert.ok(text.length); return { sums, shown };
  },
  'R10c completing a period freezes it': async () => {
    await ui.login('admin', '운영자'); await ui.menu('정산 자료·완료'); await loaded(); const name = sql("SELECT seller_name FROM settlement_events e JOIN shipment_order_lines l ON l.product_id=e.product_id WHERE l.product_name='햇살 사과' LIMIT 1");
    await ui.fill('완료 근거', '오프라인 송금 확인', { within: name });
    // 같은 단추를 연달아 두 번 누른다
    await ui.page.evaluate((seller) => { const form = [...document.querySelectorAll('.settlement-completion')].find((node) => node.innerText.includes(seller)); const button = form.querySelector('button'); button.click(); button.click(); }, name);
    await ui.says('완료 여부를 기록했습니다'); await loaded(); await ui.says('이미 완료된 기간과 겹칩니다'); await ui.shot('r10-completed');
    const periods = rows('SELECT p.seller_id,count(l.event_id)::int AS n FROM seller_settlement_periods p LEFT JOIN seller_settlement_period_event_links l ON l.period_id=p.id GROUP BY p.id'); assert.equal(periods.length, 1);
    assert.equal(periods[0].n, rows(`SELECT count(*)::int AS n FROM settlement_events WHERE seller_id='${periods[0].seller_id}'`)[0].n); return periods;
  },
  'R10d sellers see only their own settlement': async () => {
    const names = ledger().map(({ name }) => name); const seen = {};
    for (const who of ['sellera', 'sellerb']) { await ui.login(who, '판매자'); await ui.menu('내 정산 자료'); await loaded(); const text = await ui.body(); seen[who] = names.filter((name) => text.includes(name)); await ui.shot(`r10-${who}`); }
    assert.equal(seen.sellera.length, 1); assert.equal(seen.sellerb.length, 1); assert.notEqual(seen.sellera[0], seen.sellerb[0]); return seen;
  },
  'R11a password reset ends the old session': async () => {
    await ui.login('other', '구매자'); const before = mailCount();
    await ui.go('/forgot-password'); await ui.fill('이메일', people.other.email); await ui.press('재설정 링크 요청'); const link = await mail(people.other.email, 'password_reset', before);
    const fresh = `${people.other.password}-R11`; await ui.page.goto('about:blank'); await ui.page.goto(link, { timeout: 60000 }); await ui.fill('새 비밀번호(12자 이상)', fresh); await ui.fill('새 비밀번호 확인', fresh); await ui.press('비밀번호 변경'); await ui.says('비밀번호가 변경되었습니다');
    await ui.go('/account'); await ui.says('로그인이 필요합니다'); await ui.go('/login'); await ui.fill('접속 역할', '구매자'); await ui.fill('이메일', people.other.email); await ui.fill('비밀번호', people.other.password); await ui.press('로그인'); await ui.says('계정 정보 또는 권한을 확인해 주세요');
    await ui.page.goto('about:blank'); await ui.page.goto(link, { timeout: 60000 }); await ui.page.waitForFunction(() => /만료|사용|다시 요청|새 비밀번호/.test(document.body.innerText)); await ui.login('other', '구매자', fresh); await ui.shot('r11-reset');
  },
  'R11b deletion request reaches the admin': async () => {
    const fresh = `${people.other.password}-R11`; if (sql('SELECT count(*) FROM account_deletion_requests') === '0') { await ui.login('other', '구매자', fresh); await ui.menu('찜·재입고·배송지·주문·알림 설정'); await ui.press('탈퇴 요청 접수'); await ui.press('요청 접수 확인'); await ui.page.waitForFunction(() => !document.body.innerText.includes('요청 접수 확인')); }
    await ui.login('admin', '운영자'); await ui.menu('탈퇴 요청 확인'); await ui.says(`${people.other.email.slice(0, 2)}***@`); assert.ok(!(await ui.has(people.other.email)), 'address is masked'); await ui.shot('r11-deletion'); await ui.logout(); await ui.go('/account'); await ui.says('로그인이 필요합니다'); return rows('SELECT status FROM account_deletion_requests');
  },
});
