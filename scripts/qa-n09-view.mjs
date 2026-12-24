// N09 화면 확인: 1440px·430px 가로 넘침, 로그인과 주문을 키보드로만
import assert from 'node:assert/strict';
import { open, rows, run, sql } from './qa-n09-lib.mjs';
const { ui } = await open('N09 rehearsal'); const { page } = ui;
const size = (width) => page.cdp('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
const product = sql("SELECT product_id FROM shipment_order_lines WHERE product_name='들녘 쌀' LIMIT 1");
const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
/** 쪽마다 폭을 바꿔 가며 가로로 넘치는지 잰다. 넘치면 넘친 요소도 적는다. */
async function widths(paths, sizes) {
  const wrong = [];
  try {
    for (const path of paths) {
      await ui.go(path); await page.waitForFunction(() => document.body && !/불러오는 중|불러오고 있습니다|조회 중입니다/.test(document.body.innerText), null, { timeout: 30000 }); await pause(1200);
      for (const width of sizes) {
        await size(width); await pause(400);
        const over = await page.evaluate(() => { const room = document.documentElement.clientWidth; return document.documentElement.scrollWidth <= room ? null : [document.documentElement.scrollWidth, room, [...document.querySelectorAll('body *')].filter((node) => node.getBoundingClientRect().right > room + 1).slice(0, 3).map((node) => `${node.tagName}.${node.className}`)]; });
        if (over) wrong.push([path, width, over]);
      }
    }
  } finally { await page.cdp('Emulation.clearDeviceMetricsOverride', {}); }
  assert.deepEqual(wrong, []); return paths.length * sizes.length;
}
const focused = () => page.evaluate(() => { const node = document.activeElement; const label = node?.labels?.[0]?.innerText ?? node?.getAttribute?.('aria-label') ?? node?.innerText ?? ''; const ring = node ? getComputedStyle(node) : null; return { name: label.replace(/\s+/g, ' ').trim(), ring: !!ring && (ring.outlineStyle !== 'none' || ring.boxShadow !== 'none') }; });
/** Tab만 눌러 그 이름까지 간다. 초점 표시가 보이는지도 본다. */
async function tab(name) {
  for (let i = 0; i < 90; i += 1) { await page.keyboard.press('Tab'); const now = await focused(); if (now.name.startsWith(name)) { assert.ok(now.ring, `focus ring on ${name}`); return; } }
  throw new Error(`Tab never reached ${name}`);
}
const enabled = (name) => page.waitForFunction((text) => [...document.querySelectorAll('button')].some((node) => node.innerText.trim() === text && !node.disabled), name, { timeout: 60000 });
await run('view', ui, {
  'V1 customer pages fit 1440 and 430': async () => { await ui.login('customer', '구매자'); return widths(['/', '/products', `/products/${product}`, '/cart', '/account', '/account/customer', '/login', '/signup', '/forgot-password'], [1440, 430]); },
  'V2 seller pages fit 1440': async () => { await ui.login('sellerb', '판매자'); return widths(['/account', '/account/seller/products', '/account/seller/shipping', '/account/seller/support', '/account/seller/settlement', '/account/seller/orders'], [1440]); },
  'V3 admin pages fit 1440': async () => { await ui.login('admin', '운영자'); return widths(['/account', ...['monitoring', 'settlement', 'catalog', 'seller-applications', 'deletion-requests', 'proposals', 'shipping', 'home', 'promotions', 'refunds', 'support/questions', 'support/reviews', 'support/claims', 'fulfillment'].map((name) => `/account/admin/${name}`)], [1440]); },
  'V4 sign in with the keyboard only': async () => {
    const { people } = await import('./qa-n09-lib.mjs'); await ui.logout(); await ui.go('/login'); await pause(2000);
    await tab('이메일'); await page.keyboard.type(people.customer.email); await tab('비밀번호'); await page.keyboard.type(people.customer.password); await page.keyboard.press('Enter'); await ui.says('현재 역할: 구매자');
  },
  'V5 order and pay with the keyboard only': async () => {
    const before = Number(sql("SELECT count(*) FROM checkout_orders WHERE status='PAID'"));
    await ui.go(`/products/${product}`); await pause(2500); await tab('10kg 수량'); await tab('장바구니에 담기'); await page.keyboard.press('Enter');
    await enabled('결제 준비 · 15분 재고 예약'); await tab('결제 준비 · 15분 재고 예약'); await page.keyboard.press('Enter');
    await enabled('결제대기 주문 생성'); await tab('결제대기 주문 생성'); await page.keyboard.press('Enter');
    await enabled('모의 결제 승인 시험'); await tab('모의 결제 승인 시험'); await page.keyboard.press('Enter'); await ui.says('결제 확인 완료');
    // 결제한 상품은 새로고침하지 않아도 장바구니에서 빠진다
    await ui.says('장바구니가 비어 있습니다', 30000); await ui.shot('view-paid'); assert.equal(sql("SELECT count(*) FROM checkout_orders WHERE status='PAID'"), String(before + 1)); return rows('SELECT payable_won FROM checkout_orders ORDER BY created_at DESC LIMIT 1');
  },
});
