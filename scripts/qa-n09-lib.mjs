// 시험 전용(ego-browser nodejs): 안내서에 적힌 이름만으로 화면을 찾아 누르고, 결과를 격리 DB와 견준다.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';

export const root = 'D:/tmp/shoppingmall-n09-20261225';
export const web = 'http://127.0.0.1:9091';
export const api = globalThis.process.env.N09_API ?? 'http://127.0.0.1:9092';
const box = 'shoppingmall-n09-20261225';
const ssh = (command, input = '') => execFileSync('ssh', ['WSL-server', command], { input, stdio: 'pipe' }).toString().trim();
export const sql = (text) => ssh(`docker exec -i ${box}-pg psql -v ON_ERROR_STOP=1 -U postgres -d shoppingmall_n09_rehearsal -qAt`, text);
export const rows = (text) => JSON.parse(sql(`SELECT coalesce(json_agg(t),'[]') FROM (${text}) t;`));
assert.notEqual(sql('SELECT system_identifier FROM pg_control_system();'), '7622490131194466339');
export const people = JSON.parse(readFileSync(`${root}/credential.json`, 'utf8'));
/** 격리 서버의 파일 우편함에서 가장 최근에 받은 링크 */
export const mailCount = () => Number(ssh(`cat /home/daon/deploy/${box}/mail/box.jsonl 2>/dev/null | wc -l`));
export async function mail(email, purpose, after) {
  for (let i = 0; i < 40; i += 1) {
    const found = ssh(`cat /home/daon/deploy/${box}/mail/box.jsonl 2>/dev/null || true`).split('\n').filter(Boolean).slice(after)
      .map((line) => JSON.parse(line)).filter((item) => item.email === email && item.purpose === purpose).at(-1);
    if (found) return found.url;
    await new Promise((resolve) => { setTimeout(resolve, 1000); });
  }
  throw new Error(`no mail: ${purpose}`);
}

export async function open(name) {
  assert.ok((await globalThis.profiles()).some(({ id }) => id === 'ShoppingmallQA'), 'dedicated QA profile required');
  const entry = (await globalThis.listTaskSpaces()).find((space) => space.name === name);
  const task = entry && entry.ownership !== 'user' ? await globalThis.useTaskSpace(name) : await globalThis.createTaskSpace(name, { profileId: 'ShoppingmallQA' });
  return { task, ui: screen(task.page('p1')) };
}

export function screen(page) {
  const wait = (check, argument, timeout = 60000) => page.waitForFunction(check, argument, { timeout });
  const body = () => page.evaluate(() => document.body.innerText);
  /** 이름으로 요소를 찾아 표시한다. within은 그 글자를 담은 가장 좁은 묶음, nth는 같은 묶음 안의 순서다. */
  const mark = (request) => page.evaluate(({ kind, name, within, nth = 0 }) => {
    const clean = (value) => (value ?? '').replace(/\s+/g, ' ').trim();
    const same = (value) => (name.endsWith('…') ? clean(value).startsWith(name.slice(0, -1)) : clean(value) === name);
    const shown = (node) => node.getClientRects().length > 0;
    document.querySelectorAll('[data-qa]').forEach((node) => node.removeAttribute('data-qa'));
    let list = kind === 'button' ? [...document.querySelectorAll('button,a,summary')].filter((node) => shown(node) && !node.disabled && (same(node.innerText) || same(node.getAttribute('aria-label'))))
      : [...document.querySelectorAll('label')].filter((node) => {
        const own = [...node.childNodes].filter((child) => child.nodeType === 3 || child.tagName === 'SPAN').map((child) => child.textContent).join(' ');
        return shown(node) && node.control && !node.control.disabled && (same(node.innerText) || same(own));
      }).map((node) => node.control);
    if (within) {
      const size = (node) => { for (let up = node; up; up = up.parentElement) if (clean(up.innerText).includes(within)) return up.innerText.length; return Infinity; };
      const sized = list.map((node) => [node, size(node)]); const least = Math.min(...sized.map(([, value]) => value));
      list = sized.filter(([, value]) => value === least && value < Infinity).map(([node]) => node);
    }
    const node = list[nth];
    if (!node) return false;
    // 화면이 아직 동작 준비 전이면 기다린다
    if (node.tagName !== 'A' && !Object.keys(node).some((key) => key.startsWith('__reactProps$'))) return false;
    node.setAttribute('data-qa', 'n'); return node.type || node.tagName;
  }, request);
  async function find(request) {
    const end = Date.now() + 45000;
    for (;;) {
      const found = await mark(request).catch(() => false); if (found) return found;
      if (Date.now() > end) throw new Error(`not on screen: ${JSON.stringify(request)}\n${(await body()).slice(0, 2500)}`);
      await new Promise((resolve) => { setTimeout(resolve, 300); });
    }
  }
  const target = '[data-qa="n"]';
  // 찾은 직후 화면이 다시 그려져 대상이 사라졌을 때만 다시 찾는다. 눌렸는지 모르는 경우는 다시 누르지 않는다.
  const again = async (work) => { for (let i = 0; ; i += 1) try { return await work(); } catch (error) { if (i > 3 || !String(error.message).includes('matched 0 elements')) throw error; await new Promise((resolve) => { setTimeout(resolve, 700); }); } };
  const ui = {
    page, wait, body,
    says: (text, timeout) => wait((value) => document.body.innerText.replace(/\s+/g, ' ').includes(value), text, timeout)
      .catch(async () => { throw new Error(`not shown: ${text}\n${(await body()).slice(0, 3000)}`); }),
    has: async (text) => (await body()).replace(/\s+/g, ' ').includes(text),
    async press(name, { within, nth, confirm } = {}) {
      const receipt = await again(async () => { await find({ kind: 'button', name, within, nth }); return page.click(target); });
      if (confirm) { assert.ok(receipt?.dialog, `${name} asks first`); await page.acceptDialog(); }
    },
    fill: (name, value, where) => again(() => ui.fillOnce(name, value, where)),
    async fillOnce(name, value, { within, nth } = {}) {
      const type = await find({ kind: 'field', name, within, nth });
      if (type === 'checkbox' || type === 'radio') { if ((await page.evaluate(() => document.querySelector('[data-qa="n"]').checked)) !== value) await page.click(target); return; }
      if (type === 'file') { await page.setInputFiles(target, [].concat(value)); return; }
      if (type.startsWith('select')) {
        await wait((wanted) => [...document.querySelector('[data-qa="n"]')?.options ?? []].some((option) => option.text.trim() === wanted || option.text.includes(wanted)), value, 20000);
        const exact = await page.evaluate((wanted) => { const all = [...document.querySelector('[data-qa="n"]').options]; return (all.find((option) => option.text.trim() === wanted) ?? all.find((option) => option.text.includes(wanted))).value; }, value);
        await page.selectOption(target, exact); return;
      }
      if (['date', 'datetime-local', 'time'].includes(type)) {
        await page.evaluate((next) => { const node = document.querySelector('[data-qa="n"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(node, next);
          node.dispatchEvent(new Event('input', { bubbles: true })); node.dispatchEvent(new Event('change', { bubbles: true })); }, value); return;
      }
      await page.fill(target, String(value));
    },
    go: (path) => page.goto(`${web}${path}`, { timeout: 90000 }),
    shot: (name) => page.screenshot({ path: `${root}/evidence/${name}.png` }),
    async menu(name) { await ui.go('/account'); await ui.press(name); },
    // 다른 프로젝트가 서버를 많이 쓰면 연결이 한 번씩 끊긴다. 그때는 화면을 새로 열고 다시 한다.
    async logout() {
      for (let i = 0; ; i += 1) {
        try {
          await ui.go('/account'); await wait(() => /현재 역할|로그인이 필요합니다|확인할 수 없습니다/.test(document.body.innerText), undefined, 25000);
          if (await ui.has('로그인이 필요합니다')) return;
          if (await ui.has('현재 역할')) { await ui.press('로그아웃'); await wait(() => location.pathname === '/login' && document.querySelector('#login-email'), undefined, 40000); return; }
        } catch (error) { if (i > 3) throw error; }
        if (i > 3) throw new Error('logout failed'); if (i) console.log(`logout again ${i}`);
      }
    },
    async login(who, role, password = people[who].password) {
      await ui.logout(); await ui.go('/login'); await ui.fill('접속 역할', role); await ui.fill('이메일', people[who].email); await ui.fill('비밀번호', password);
      await ui.press('로그인'); await ui.says(`현재 역할: ${role}`);
    },
    async signup(who) {
      const before = mailCount();
      await ui.logout(); await ui.go('/login'); await ui.press('가입하기'); await ui.fill('이메일', people[who].email); await ui.press('확인 링크 요청'); await ui.says('확인 링크를 보내드립니다');
      await page.goto('about:blank'); await page.goto(await mail(people[who].email, 'customer_signup', before), { timeout: 60000 });
      await ui.fill('비밀번호(12자 이상)', people[who].password); await ui.fill('비밀번호 확인', people[who].password); await ui.press('구매자 가입'); await ui.says('가입되었습니다');
    },
  };
  return ui;
}

export async function run(name, ui, steps) {
  const only = globalThis.process.env.N09_ONLY; const log = `${root}/evidence/results.jsonl`;
  for (const [title, step] of Object.entries(steps)) {
    if (only && !title.startsWith(only)) continue;
    const start = Date.now();
    try { const seen = await step(); appendFileSync(log, `${JSON.stringify({ name, title, ok: true, seen, seconds: Math.round((Date.now() - start) / 1000) })}\n`); console.log(`ok ${title} ${JSON.stringify(seen ?? '')}`); }
    catch (error) { await ui?.shot(`failed-${name}`).catch(() => undefined); appendFileSync(log, `${JSON.stringify({ name, title, ok: false, error: String(error.message).slice(0, 400) })}\n`); console.log(`FAIL ${title}: ${String(error.stack).slice(0, 3500)}`); return; }
  }
}
