/* eslint-disable @typescript-eslint/no-require-imports -- Expo가 설정 파일을 CommonJS로 읽는다 */
// 배포용 빌드에서 HTTP는 빌드에 넣은 API 서버에만 허용한다. 개발 빌드는 Metro에 연결해야 하므로 HTTP를 모두 허용한다.
const { mkdirSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { withAndroidManifest, withDangerousMod } = require('expo/config-plugins');

const xml = (body) => `<?xml version="1.0" encoding="utf-8"?>\n<network-security-config>\n${body}</network-security-config>\n`;

function networkSecurityXml(apiOrigin) {
  let server = '';
  if (apiOrigin) {
    let url;
    try { url = new URL(apiOrigin); } catch { /* 아래에서 거부한다 */ }
    if (!url || url.origin !== apiOrigin) throw new Error('API 주소는 http(s)://호스트[:포트] 형식이어야 합니다');
    if (url.protocol === 'http:') server = `  <domain-config cleartextTrafficPermitted="true">\n    <domain includeSubdomains="false">${url.hostname}</domain>\n  </domain-config>\n`;
  }
  return xml(`  <base-config cleartextTrafficPermitted="false" />\n${server}`);
}

function withServerNetwork(config) {
  const written = withDangerousMod(config, ['android', (current) => {
    const save = (variant, text) => {
      const folder = join(current.modRequest.platformProjectRoot, 'app', 'src', variant, 'res', 'xml');
      mkdirSync(folder, { recursive: true }); writeFileSync(join(folder, 'network_security_config.xml'), text);
    };
    save('main', networkSecurityXml(process.env.EXPO_PUBLIC_API_ORIGIN));
    for (const variant of ['debug', 'debugOptimized']) save(variant, xml('  <base-config cleartextTrafficPermitted="true" />\n'));
    return current;
  }]);
  return withAndroidManifest(written, (current) => {
    current.modResults.manifest.application[0].$['android:networkSecurityConfig'] = '@xml/network_security_config';
    return current;
  });
}

module.exports = withServerNetwork;
module.exports.networkSecurityXml = networkSecurityXml;
