// R1·R2: 분류와 판매자 준비, 가입, 판매자 신청·반려·재신청·승인
import assert from 'node:assert/strict';
import { open, people, rows, run, sql } from './qa-n09-lib.mjs';
const { ui } = await open('N09 rehearsal');
const apply = async (who, name) => { await ui.login(who, '구매자'); await ui.menu('판매자 신청'); await ui.fill('신청 판매자 이름', name); await ui.press('판매자 신청하기'); await ui.says(`${name}: 심사 대기`); };
await run('r1', ui, {
  'R1 admin sign-in and categories': async () => {
    await ui.login('admin', '운영자'); await ui.menu('분류·판매자 등록');
    for (const name of ['농산물', '가공식품']) { await ui.fill('대분류 이름', name); await ui.press('대분류 등록'); await ui.says('등록했습니다'); await ui.page.waitForFunction((value) => [...document.querySelectorAll('#minor-parent option')].some((o) => o.text === value), name, { timeout: 20000 }); }
    for (const [major, name] of [['농산물', '과일'], ['농산물', '곡물'], ['가공식품', '김치']]) { await ui.fill('상위 대분류', major); await ui.fill('소분류 이름', name); await ui.press('소분류 등록'); await ui.page.waitForFunction((value) => document.body.innerText.includes(value), name, { timeout: 20000 }); }
    await ui.fill('분류 이름', '산지 농가'); await ui.press('판매자 분류 등록'); await ui.page.waitForFunction(() => [...document.querySelectorAll('#seller-category option')].some((o) => o.text === '산지 농가'), undefined, { timeout: 20000 });
    for (const name of ['햇살농원', '들녘상회']) { await ui.fill('판매자 분류', '산지 농가'); await ui.fill('판매자 이름', name); await ui.press('판매자 등록'); await ui.page.waitForFunction((value) => document.body.innerText.includes(value), name, { timeout: 20000 }); }
    await ui.shot('r1-catalog');
    return rows(`SELECT (SELECT count(*) FROM product_categories) AS categories,(SELECT string_agg(display_name,',' ORDER BY display_name) FROM sellers) AS sellers`);
  },
  'R2a two sign-ups by mail link': async () => {
    await ui.signup('sellera'); await ui.signup('sellerb');
    const n = Number(sql(`SELECT count(*) FROM account_identities WHERE verified_at IS NOT NULL AND identifier IN ('${people.sellera.email}','${people.sellerb.email}')`)); assert.equal(n, 2); return n;
  },
  'R2b apply, approve one, reject one': async () => {
    await apply('sellera', '햇살농원'); await apply('sellerb', '들녘');
    await ui.login('admin', '운영자'); await ui.menu('판매자 신청 심사');
    const application = (name) => ui.page.evaluate((value) => [...document.querySelectorAll('li.seller-review-item')].findIndex((node) => node.querySelector('h2').innerText === value), name);
    await ui.says('심사 대기');
    await ui.fill('반려 사유', '등록된 판매자 이름과 다릅니다', { nth: await application('들녘') }); await ui.press('반려', { nth: await application('들녘') }); await ui.says('반려 사유를 기록했습니다');
    await ui.fill('연결할 등록 판매자', '햇살농원'); await ui.press('승인'); await ui.says('판매자 소속을 승인했습니다'); await ui.shot('r2-review');
  },
  'R2c rejected applicant sees the reason, applies again and is approved': async () => {
    await ui.login('sellerb', '구매자'); await ui.menu('판매자 신청'); await ui.says('등록된 판매자 이름과 다릅니다'); await ui.fill('신청 판매자 이름', '들녘상회'); await ui.press('판매자 신청하기'); await ui.says('들녘상회: 심사 대기');
    await ui.login('admin', '운영자'); await ui.menu('판매자 신청 심사'); await ui.fill('연결할 등록 판매자', '들녘상회'); await ui.press('승인'); await ui.says('판매자 소속을 승인했습니다');
    for (const who of ['sellera', 'sellerb']) await ui.login(who, '판매자');
    return rows('SELECT display_name,status,review_reason FROM seller_applications ORDER BY created_at');
  },
});
