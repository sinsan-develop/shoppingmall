// 단독 실행 APK 빌드에서 파일이나 명령을 건드리지 않는 판단만 모았다.
const origin = (value, name) => {
  let url;
  try { url = new URL(value); } catch { /* 아래에서 거부한다 */ }
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.origin !== value)
    throw new Error(`${name} 주소는 http(s)://호스트[:포트] 형식이어야 합니다`);
  return value;
};
export const checkOrigins = ({ apiOrigin, webOrigin }) => ({ apiOrigin: origin(apiOrigin, 'API'), webOrigin: origin(webOrigin, '웹') });

/** 셸에 남은 모의 기능 설정이 배포판에 들어가지 않게 공개 설정을 모두 지우고 주소만 넣는다. */
export const buildEnvironment = (env, { apiOrigin, webOrigin }) => ({
  ...Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith('EXPO_PUBLIC_'))),
  CI: '1', NODE_ENV: 'production', EXPO_PUBLIC_API_ORIGIN: apiOrigin, EXPO_PUBLIC_WEB_ORIGIN: webOrigin,
});

export const wantedAbis = ['arm64-v8a', 'x86_64'];
const unusedPermissions = ['SYSTEM_ALERT_WINDOW', 'READ_EXTERNAL_STORAGE', 'WRITE_EXTERNAL_STORAGE'].map((name) => `android.permission.${name}`);
export function checkApk(apk, expected) {
  const url = new URL(expected.apiOrigin);
  const hosts = url.protocol === 'http:' ? [url.hostname] : [];
  const same = (left, right) => [...left].sort().join() === [...right].sort().join();
  const extra = apk.permissions.filter((name) => unusedPermissions.includes(name));
  return [
    apk.packageName !== expected.packageName && `앱 ID가 다릅니다: ${apk.packageName}`,
    (apk.versionName !== expected.versionName || apk.versionCode !== expected.versionCode) && `버전이 다릅니다: ${apk.versionName} (${apk.versionCode})`,
    apk.debuggable && '디버그 가능한 앱입니다',
    !apk.hasBundle && '앱 안에 실행 코드가 없습니다',
    !apk.bundleHasOrigins && '실행 코드에 서버 주소가 없습니다',
    !same(apk.abis, wantedAbis) && `CPU 구성이 다릅니다: ${apk.abis.join(', ')}`,
    (apk.baseCleartext || !same(apk.cleartextHosts, hosts)) && `HTTP 허용 범위가 다릅니다: ${apk.baseCleartext ? '모든 주소' : apk.cleartextHosts.join(', ')}`,
    apk.signers !== 1 && '서명을 확인하지 못했습니다',
    extra.length > 0 && `쓰지 않는 권한이 있습니다: ${extra.join(', ')}`,
  ].filter(Boolean);
}
