// 관리자 계정 생성·비밀번호 재설정. 소유자가 터미널에서 직접 실행한다.
// 사용법: manage-admin.ts <create|reset> --database <DB 이름> --system-id <PostgreSQL system ID>
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { Writable, type Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { Pool } from 'pg';
import {
  AdminAccountError, createAdmin, inspectAdmin, resetAdminPassword,
  type AdminInput, type AdminState, type AdminTarget,
} from '../src/auth/admin-account.js';

type Terminal = {
  interactive: boolean;
  say: (text: string) => void;
  ask: (prompt: string) => Promise<string>;
  askHidden: (prompt: string) => Promise<string>;
};
type AdminStore = {
  inspect: (target: AdminTarget) => Promise<AdminState>;
  create: (target: AdminTarget, input: AdminInput) => Promise<void>;
  reset: (target: AdminTarget, input: AdminInput) => Promise<void>;
};
const passwordAttempts = 3;
const cancelled = () => new AdminAccountError('취소했습니다. 아무것도 바꾸지 않았습니다.');

function parse(args: string[]): { action: 'create' | 'reset'; target: AdminTarget } {
  const usage = new AdminAccountError('사용법: manage-admin.ts <create|reset> --database <DB 이름> --system-id <숫자>');
  const [action, ...rest] = args;
  if ((action !== 'create' && action !== 'reset') || rest.length !== 4) throw usage;
  const values = new Map([[rest[0], rest[1]], [rest[2], rest[3]]]);
  const database = values.get('--database');
  const systemId = values.get('--system-id');
  if (!database || !systemId || !/^\d+$/.test(systemId)) throw usage;
  return { action, target: { database, systemId } };
}

async function readPassword(io: Terminal): Promise<string> {
  for (let attempt = 1; attempt <= passwordAttempts; attempt += 1) {
    const password = await io.askHidden('새 비밀번호(영문·숫자·기호 12자 이상, 화면에 표시되지 않음): ');
    // 터미널과 브라우저의 한글 입력 방식이 달라 같은 비밀번호로 로그인하지 못할 수 있다.
    if (!/^[\x20-\x7e]{12,1024}$/.test(password)) {
      io.say('영문·숫자·기호로 12자 이상 입력해 주세요.');
      continue;
    }
    if (await io.askHidden('새 비밀번호 확인: ') === password) return password;
    io.say('두 비밀번호가 다릅니다. 처음부터 다시 입력해 주세요.');
  }
  throw new AdminAccountError('비밀번호를 정하지 못해 멈췄습니다. 아무것도 바꾸지 않았습니다.');
}

export async function runManageAdmin(args: string[], env: Record<string, string | undefined>,
  io: Terminal, store: AdminStore): Promise<void> {
  const { action, target } = parse(args);
  if (!io.interactive) throw new AdminAccountError('소유자가 터미널에서 직접 실행해야 합니다.');
  const owner = env.EMAIL_TO?.trim().toLowerCase();
  if (!env.DATABASE_URL || !owner) throw new AdminAccountError('DATABASE_URL과 EMAIL_TO 설정이 필요합니다.');

  const state = await store.inspect(target);
  io.say(`대상 DB: ${target.database} (system ID 확인됨), 현재 관리자 ${state.admins}명`);
  if (action === 'create' && (state.status === 'configured' || state.status === 'conflict')) {
    throw new AdminAccountError('이미 관리자가 있어 새로 만들지 않습니다.');
  }
  if (action === 'reset' && state.status !== 'configured') {
    throw new AdminAccountError('비밀번호를 재설정할 관리자가 없습니다.');
  }

  const email = (await io.ask('관리자 이메일: ')).trim().toLowerCase();
  if (email !== owner) {
    throw new AdminAccountError('입력한 이메일이 EMAIL_TO 설정과 다릅니다. 아무것도 바꾸지 않았습니다.');
  }
  const password = await readPassword(io);
  const word = action === 'create' ? '생성' : '재설정';
  const question = action === 'create' ? '관리자 1명을 만들까요?' : '비밀번호를 바꾸고 기존 로그인을 모두 끊을까요?';
  if ((await io.ask(`${question} 계속하려면 '${word}'을 입력하세요: `)).trim().normalize('NFC') !== word) throw cancelled();

  await store[action](target, { email, password });
  io.say(action === 'create'
    ? '완료: 관리자 계정을 만들었습니다. 운영자 역할로 로그인하세요.'
    : '완료: 관리자 비밀번호를 바꿨습니다. 새 비밀번호로 다시 로그인하세요.');
}

export function createTerminal(input: Readable & { isTTY?: boolean }, output: Writable & { isTTY?: boolean }) {
  // 질문에 보이는 답을 할 때만 입력을 화면에 되비친다. 그 밖에는 항상 가린다.
  let echo = false;
  let closed = false;
  let cancel: (() => void) | undefined;
  const screen = new Writable({
    write(chunk, _encoding, done) {
      if (echo) output.write(chunk);
      done();
    },
  });
  const reader = createInterface({ input, output: screen, terminal: true, historySize: 0 });
  reader.on('SIGINT', () => cancel?.());
  reader.on('close', () => { closed = true; cancel?.(); });

  function question(prompt: string, visible: boolean): Promise<string> {
    if (closed) return Promise.reject(cancelled());
    // 질문 전에 미리 친 글자는 버린다.
    reader.write(null, { ctrl: true, name: 'e' });
    reader.write(null, { ctrl: true, name: 'u' });
    return new Promise((resolveAnswer, reject) => {
      const finish = () => { echo = false; cancel = undefined; };
      cancel = () => { finish(); output.write('\n'); reject(cancelled()); };
      if (!visible) output.write(prompt);
      echo = visible;
      reader.question(visible ? prompt : '', (answer) => {
        finish();
        if (!visible) output.write('\n');
        resolveAnswer(answer);
      });
    });
  }
  return {
    interactive: Boolean(input.isTTY && output.isTTY),
    say: (text: string) => { output.write(`${text}\n`); },
    ask: (prompt: string) => question(prompt, true),
    askHidden: (prompt: string) => question(prompt, false),
    close: () => reader.close(),
  };
}

async function main(): Promise<void> {
  const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const io = interactive ? createTerminal(process.stdin, process.stdout) : undefined;
  const refuse = () => { throw new AdminAccountError('소유자가 터미널에서 직접 실행해야 합니다.'); };
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1, connectionTimeoutMillis: 5000 });
  pool.on('error', () => undefined);
  try {
    await runManageAdmin(process.argv.slice(2), process.env,
      io ?? { interactive: false, say: refuse, ask: refuse, askHidden: refuse }, {
        inspect: (target) => inspectAdmin(pool, target),
        create: (target, input) => createAdmin(pool, target, input),
        reset: (target, input) => resetAdminPassword(pool, target, input),
      });
  } catch (error) {
    // DB 오류 원문에는 접속 정보나 입력값이 섞일 수 있어 보여 주지 않는다.
    console.error(error instanceof AdminAccountError ? error.message
      : 'DB 오류로 결과를 확인하지 못했습니다. 같은 명령을 다시 실행해 현재 관리자 상태를 확인하세요.');
    process.exitCode = 1;
  } finally {
    io?.close();
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
