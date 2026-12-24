import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createTerminal, runManageAdmin } from '../scripts/manage-admin.ts';

const owner = 'owner@example.invalid';
const password = 'unit-owner-password-123';
const target = ['--database', 'unit_db', '--system-id', '123'];
const env = { DATABASE_URL: 'postgresql://unit:db-secret-value@127.0.0.1:1/unit_db', EMAIL_TO: owner };

function fakeTerminal({ email = owner, passwords = [password, password], confirm = '생성', interactive = true } = {}) {
  const shown = [];
  const asked = [];
  const hidden = [...passwords];
  const visible = [email, confirm];
  return {
    shown, asked, interactive,
    say: (text) => { shown.push(text); },
    ask: async (prompt) => { asked.push(prompt); return visible.shift(); },
    askHidden: async (prompt) => { asked.push(prompt); return hidden.shift(); },
  };
}

function fakeStore(state = { admins: 0, status: 'none' }) {
  const calls = [];
  return {
    calls,
    inspect: async (goal) => { calls.push(['inspect', goal]); return state; },
    create: async (goal, input) => { calls.push(['create', goal, input]); },
    reset: async (goal, input) => { calls.push(['reset', goal, input]); },
  };
}
const writes = (store) => store.calls.filter(([name]) => name !== 'inspect');

test('create passes the typed owner password only to the store and never shows it', async () => {
  const io = fakeTerminal();
  const store = fakeStore();
  await runManageAdmin(['create', ...target], env, io, store);
  assert.deepEqual(writes(store), [['create', { database: 'unit_db', systemId: '123' }, { email: owner, password }]]);
  const output = [...io.shown, ...io.asked].join('\n');
  assert.match(output, /unit_db/);
  assert.match(output, /관리자 0명/);
  assert.match(output, /만들었습니다/);
  for (const secret of [password, 'db-secret-value', owner]) assert.ok(!output.includes(secret));
});

test('reset needs a configured admin and its own confirmation word', async () => {
  const store = fakeStore({ admins: 1, status: 'configured' });
  await assert.rejects(runManageAdmin(['reset', ...target], env, fakeTerminal(), store), /취소/);
  assert.equal(writes(store).length, 0);
  await runManageAdmin(['reset', ...target], env, fakeTerminal({ confirm: '재설정' }), store);
  assert.equal(writes(store)[0][0], 'reset');
  const io = fakeTerminal({ confirm: '재설정' });
  await assert.rejects(runManageAdmin(['reset', ...target], env, io, fakeStore()), /관리자가 없습니다/);
  assert.equal(io.asked.length, 0);
});

test('create stops before asking anything when an admin already exists', async () => {
  for (const status of ['configured', 'conflict']) {
    const store = fakeStore({ admins: 1, status });
    const io = fakeTerminal();
    await assert.rejects(runManageAdmin(['create', ...target], env, io, store), /이미/);
    assert.equal(io.asked.length, 0);
    assert.equal(writes(store).length, 0);
  }
});

test('a non-interactive run and missing or unknown arguments are refused before the database is read', async () => {
  const cases = [
    [['create', ...target], env, false],
    [[], env, true],
    [['delete', ...target], env, true],
    [['create'], env, true],
    [['create', '--database', 'unit_db'], env, true],
    [['create', ...target, '--password', password], env, true],
    [['create', '--database', 'unit_db', '--database', 'x', '--system-id', '123'], env, true],
    [['create', '--database', 'unit_db', '--system-id', 'abc'], env, true],
    [['create', ...target], { ...env, EMAIL_TO: '' }, true],
    [['create', ...target], { ...env, DATABASE_URL: '' }, true],
  ];
  for (const [args, values, interactive] of cases) {
    const store = fakeStore();
    await assert.rejects(runManageAdmin(args, values, fakeTerminal({ interactive }), store));
    assert.equal(store.calls.length, 0);
  }
});

test('a different email, unusable passwords, or a missing confirmation change nothing', async () => {
  const korean = '비밀번호를한글로입력했습니다';
  for (const options of [
    { email: 'other@example.invalid' }, { confirm: 'yes' }, { confirm: '' },
    { passwords: ['short', 'short-again', 'tiny'] },
    { passwords: [password, `${password}x`, password, `${password}y`, password, `${password}z`] },
    { passwords: [korean, korean, korean] },
  ]) {
    const store = fakeStore();
    const io = fakeTerminal(options);
    await assert.rejects(runManageAdmin(['create', ...target], env, io, store));
    assert.equal(writes(store).length, 0);
    for (const secret of options.passwords ?? []) assert.ok(!io.shown.join('\n').includes(secret));
  }
  const store = fakeStore();
  await runManageAdmin(['create', ...target], env, fakeTerminal({ email: ' OWNER@example.invalid ',
    passwords: [password, 'mistyped-password', password, password] }), store);
  assert.equal(writes(store)[0][2].password, password);
});

function ttyPair() {
  const input = new PassThrough();
  input.isTTY = true;
  input.setRawMode = () => input;
  const output = new PassThrough();
  output.isTTY = true;
  output.columns = 80;
  let text = '';
  output.on('data', (chunk) => { text += chunk; });
  return { input, output, text: () => text };
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

test('the real terminal reader hides passwords, supports backspace and echoes visible answers', async () => {
  const tty = ttyPair();
  const io = createTerminal(tty.input, tty.output);
  const secret = io.askHidden('비밀번호: ');
  tty.input.write('hidden-valuX');
  await tick();
  tty.input.write('\x7fe\r');
  assert.equal(await secret, 'hidden-value');
  tty.input.write('typed-too-early');
  await tick();
  assert.doesNotMatch(tty.text(), /hidden|valu|early/);
  const visible = io.ask('이메일: ');
  tty.input.write('owner\r');
  assert.equal(await visible, 'owner');
  assert.match(tty.text(), /이메일: [\s\S]*owner/);
  assert.doesNotMatch(tty.text(), /early/);
  const cancelled = io.askHidden('비밀번호: ');
  tty.input.write('partial\x03');
  await assert.rejects(cancelled, /취소/);
  assert.doesNotMatch(tty.text(), /partial/);
  io.close();
});

test('closed input rejects instead of leaving the command waiting', async () => {
  const tty = ttyPair();
  const io = createTerminal(tty.input, tty.output);
  const answer = io.askHidden('비밀번호: ');
  tty.input.end();
  await assert.rejects(answer, /취소/);
  await assert.rejects(io.ask('다시: '), /취소/);
});

test('the actual command refuses piped input without printing connection secrets', () => {
  const result = spawnSync(process.execPath, ['--import', 'tsx',
    fileURLToPath(new URL('../scripts/manage-admin.ts', import.meta.url)), 'create', ...target], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    encoding: 'utf8',
    env: { ...process.env, ...env },
    input: `${owner}\n${password}\n${password}\n생성\n`,
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /터미널/);
  assert.doesNotMatch(result.stdout + result.stderr, /db-secret-value|unit-owner-password/);
});
