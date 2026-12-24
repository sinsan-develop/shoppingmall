import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

// 개발 서버(StrictMode)는 화면 준비 코드를 두 번 실행한다. 첫 실행이 주소에서 번호를 지워도 링크는 살아 있어야 한다.
for (const path of ['/reset-password', '/admin-setup']) test(`${path} keeps its one-time link when the effect runs twice`, async (t) => {
  const localRequire = createRequire(import.meta.url); const mobileRequire = createRequire(new URL('../../mobile/package.json', import.meta.url));
  const { build } = mobileRequire('esbuild'); const React = localRequire('react'); const { act, create } = mobileRequire('react-test-renderer');
  const bundle = await build({ stdin: { contents: `export { default } from "./app${path}/page";`, resolveDir: fileURLToPath(new URL('../', import.meta.url)), loader: 'tsx' },
    bundle: true, write: false, platform: 'node', format: 'cjs', jsx: 'automatic', external: ['react', 'react/jsx-runtime'], define: { 'process.env.NODE_ENV': '"development"' } });
  const mod = { exports: {} }; new Function('require', 'module', 'exports', bundle.outputFiles[0].text)(localRequire, mod, mod.exports);
  const previous = { window: globalThis.window, act: globalThis.IS_REACT_ACT_ENVIRONMENT }; const listeners = new Set();
  const location = { pathname: path, search: '', hash: '' };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { location, history: { replaceState: () => { location.hash = ''; } },
    addEventListener: (_name, run) => listeners.add(run), removeEventListener: (_name, run) => listeners.delete(run) };
  let tree; const close = () => act(async () => tree.unmount());
  t.after(() => { globalThis.window = previous.window; globalThis.IS_REACT_ACT_ENVIRONMENT = previous.act; });
  const open = async (hash) => { location.hash = hash; await act(async () => { tree = create(React.createElement(React.StrictMode, null, React.createElement(mod.exports.default))); }); };
  const usable = () => tree.root.findByType('button').props.disabled === false;

  await open(`#token=${'T'.repeat(43)}`); assert.equal(location.hash, '', 'the address no longer shows the link'); assert.equal(usable(), true);
  // 열린 화면에 번호 없는 링크가 새로 들어오면 전처럼 막는다
  location.hash = '#token='; await act(async () => listeners.forEach((run) => run())); assert.equal(usable(), false); await close();
  await open(''); assert.equal(usable(), false, 'no link, no form'); assert.ok(tree.root.findAllByProps({ role: 'alert' }).length); await close();
});
