import { useMemo } from 'react';
import { SafeAreaView, Text } from 'react-native';
import { randomUUID } from 'expo-crypto';
import CustomerApp from './src/CustomerApp';
import { CustomerApi } from './src/customer-api';
import { pickAttachment } from './src/attachment-picker';
import { enableMockPayment } from './src/mock-payment';
import { deviceNotifications, enableMockNotifications } from './src/device-notifications';
import { devicePush } from './src/device-push';
import { createKakaoMockBridge,enableKakaoMock } from './src/kakao-mock-bridge';
import { createPgMockBridge, enablePgMock } from './src/pg-mock-bridge';

export default function App() {
  const apiOrigin = process.env.EXPO_PUBLIC_API_ORIGIN;
  const webOrigin = process.env.EXPO_PUBLIC_WEB_ORIGIN;
  const api = useMemo(() => {
    if (!apiOrigin || !webOrigin) return undefined;
    try { return new CustomerApi({ apiOrigin, webOrigin, createKey: randomUUID }); }
    catch { return undefined; }
  }, [apiOrigin, webOrigin]);
  const kakaoMock=useMemo(()=>api&&enableKakaoMock?createKakaoMockBridge(api):undefined,[api]);
  const pgMock = useMemo(() => api && enablePgMock ? createPgMockBridge(api) : undefined, [api]);
  if (!api) return <SafeAreaView><Text>API·허용 웹 Origin 설정을 확인해 주세요. 비밀값은 앱 공개 설정에 넣지 않습니다.</Text></SafeAreaView>;
  return <CustomerApp api={api} imageOrigin={apiOrigin} pickAttachment={pickAttachment}
    kakaoMock={kakaoMock} pgMock={pgMock}
    push={devicePush} notifications={deviceNotifications} enableMockNotifications={enableMockNotifications}
    enableMockPayment={enableMockPayment} />;
}
