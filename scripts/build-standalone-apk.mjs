// 개발 서버(Metro) 없이 실행되는 Android 개발 배포판을 만들고 검사한다. 사용법은 docs/MOBILE_DEVELOPMENT_GUIDE.md에 있다.
// node scripts/build-standalone-apk.mjs --api-origin <주소> --web-origin <주소> --work <없는 짧은 폴더> --out <결과 폴더> [--allow-dirty]
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { buildEnvironment, checkApk, checkOrigins, wantedAbis } from './standalone-apk-core.mjs';

const { values } = parseArgs({ options: { 'api-origin': { type: 'string' }, 'web-origin': { type: 'string' }, work: { type: 'string' }, out: { type: 'string' }, 'allow-dirty': { type: 'boolean' } } });
const stop = (message) => { console.error(message); process.exit(1); };
let origins;
try { origins = checkOrigins({ apiOrigin: values['api-origin'], webOrigin: values['web-origin'] }); } catch (error) { stop(error.message); }
if (!values.work || !values.out) stop('--work와 --out 폴더를 지정해 주세요');
const sdk = process.env.ANDROID_HOME; if (!sdk || !process.env.JAVA_HOME) stop('ANDROID_HOME과 JAVA_HOME을 설정해 주세요');
const work = resolve(values.work); const out = resolve(values.out);
if (existsSync(work)) stop(`작업 폴더가 이미 있습니다: ${work}`);

const root = fileURLToPath(new URL('../', import.meta.url));
const windows = process.platform === 'win32';
const git = (args, env) => execFileSync('git', args, { cwd: root, env: { ...process.env, ...env }, maxBuffer: 1e9, stdio: ['ignore', 'pipe', 'ignore'] });
const dirty = git(['status', '--porcelain']).toString().trim() !== '';
if (dirty && !values['allow-dirty']) stop('커밋하지 않은 변경이 있습니다. 커밋한 뒤 빌드해 주세요');
// 커밋 전 시험 빌드는 작업 파일을 임시 색인에 담아 같은 방식으로 꺼낸다. 실제 색인은 바꾸지 않는다.
let tree = git(['rev-parse', 'HEAD^{tree}']).toString().trim();
if (dirty) {
  const index = { GIT_INDEX_FILE: join(tmpdir(), `standalone-apk-${process.pid}.index`) };
  try { git(['read-tree', 'HEAD'], index); git(['add', '-A'], index); tree = git(['write-tree'], index).toString().trim(); } finally { rmSync(index.GIT_INDEX_FILE, { force: true }); }
}
const env = buildEnvironment(process.env, origins);
/** .bat 도구는 셸이 있어야 실행된다. 인자는 모두 이 파일에 적힌 값이나 따옴표로 감싼 경로다. */
const run = (command, cwd, capture = false) => {
  const result = spawnSync(command, { cwd, env, shell: true, maxBuffer: 1e9, stdio: capture ? 'pipe' : 'inherit' });
  if (result.status !== 0) stop(`실패: ${command}\n${capture ? result.stderr : ''}`);
  return capture ? result.stdout.toString('utf8') : '';
};
mkdirSync(work, { recursive: true }); mkdirSync(out, { recursive: true });
execFileSync('tar', ['-x'], { cwd: work, input: git(['archive', tree]) });
const mobile = join(work, 'apps/mobile'); const android = join(mobile, 'android');
run('pnpm install --frozen-lockfile --filter @shoppingmall/mobile... --virtual-store-dir node_modules/.p --config.virtual-store-dir-max-length=20', work);
run('pnpm exec expo prebuild --platform android --no-install', mobile);
run(`${windows ? '.\\gradlew.bat' : './gradlew'} assembleRelease -PreactNativeArchitectures=${wantedAbis.join(',')} --max-workers=2 --no-daemon --console=plain`, android);
const built = join(android, 'app/build/outputs/apk/release/app-release.apk');

const tools = join(sdk, 'build-tools', readdirSync(join(sdk, 'build-tools')).filter((name) => /^\d+\.\d+\.\d+$/.test(name)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1));
const aapt = (args) => execFileSync(join(tools, windows ? 'aapt2.exe' : 'aapt2'), ['dump', ...args], { maxBuffer: 1e9 }).toString('utf8');
const badging = aapt(['badging', built]);
const [, packageName, versionCode, versionName] = badging.match(/^package: name='([^']+)' versionCode='(\d+)' versionName='([^']*)'/m) ?? [];
const files = execFileSync('jar', ['tf', built], { env: { ...env, PATH: `${join(env.JAVA_HOME, 'bin')}${windows ? ';' : ':'}${env.PATH ?? env.Path}` } }).toString().split(/\r?\n/);
const manifest = aapt(['xmltree', built, '--file', 'AndroidManifest.xml']);
// 배포용 빌드는 자원 파일 이름을 줄이므로 이름표에서 실제 경로를 찾는다.
const configPath = aapt(['resources', built]).match(/xml\/network_security_config\s+\(\)[^\n]*?\(file\) (\S+)/)?.[1];
if (!configPath || !manifest.includes('networkSecurityConfig')) stop('APK에 서버 허용 설정이 없습니다');
const network = aapt(['xmltree', built, '--file', configPath]);
const allowed = (block) => /cleartextTrafficPermitted[^\n]*=true/.test(block);
const blocks = network.split(/(?=E: (?:base|domain)-config)/);
const bundle = files.includes('assets/index.android.bundle') ? readFileSync(join(android, 'app/build/generated/assets/react/release/index.android.bundle')) : Buffer.alloc(0);
const certificates = run(`"${join(tools, windows ? 'apksigner.bat' : 'apksigner')}" verify --print-certs "${built}"`, work, true);
const { expo } = JSON.parse(readFileSync(join(mobile, 'app.json'), 'utf8'));
const apk = {
  packageName, versionName, versionCode: Number(versionCode), debuggable: /application-debuggable|testOnly/.test(badging),
  hasBundle: bundle.length > 0, bundleHasOrigins: [origins.apiOrigin, origins.webOrigin].every((value) => bundle.includes(value)),
  abis: [...new Set(files.map((name) => name.match(/^lib\/([^/]+)\//)?.[1]).filter(Boolean))].sort(),
  baseCleartext: blocks.filter((block) => block.startsWith('E: base-config')).some(allowed),
  cleartextHosts: blocks.filter((block) => block.startsWith('E: domain-config') && allowed(block)).flatMap((block) => [...block.matchAll(/T: '([^']+)'/g)].map(([, host]) => host.trim()).filter(Boolean)),
  signers: [...certificates.matchAll(/certificate SHA-256 digest: /g)].length,
  permissions: [...badging.matchAll(/^uses-permission: name='([^']+)'/gm)].map(([, name]) => name).sort(),
};
const problems = checkApk(apk, { packageName: expo.android.package, versionName: expo.version, versionCode: expo.android.versionCode, apiOrigin: origins.apiOrigin });
if (problems.length) stop(`APK가 계약과 다릅니다\n- ${problems.join('\n- ')}\n${JSON.stringify(apk, null, 1)}`);
const name = `owoolmall-dev-${versionName}-${versionCode}`;
copyFileSync(built, join(out, `${name}.apk`));
const info = { file: `${name}.apk`, sha256: createHash('sha256').update(readFileSync(built)).digest('hex'), builtAt: new Date().toISOString(),
  commit: git(['rev-parse', 'HEAD']).toString().trim(), uncommittedChanges: dirty, appSourceTree: git(['rev-parse', `${tree}:apps/mobile`]).toString().trim(),
  lockfile: git(['rev-parse', `${tree}:pnpm-lock.yaml`]).toString().trim(), ...origins, bundleSha256: createHash('sha256').update(bundle).digest('hex'),
  certificateSha256: certificates.match(/certificate SHA-256 digest: (\w+)/)[1], ...apk };
writeFileSync(join(out, `${name}.json`), `${JSON.stringify(info, null, 2)}\n`);
console.log(JSON.stringify(info, null, 2));
