import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { CustomerApiError, type CustomerApi, type PushDevices } from './customer-api';
import type { DevicePush } from './device-push-core';

const reasons: Record<string, string> = {
  permission_required: '기기 알림이 허용되지 않았습니다. Android 알림 권한을 먼저 허용해 주세요.',
  setup_required: '이 앱에는 푸시 연결 설정이 없어 기기를 등록할 수 없습니다. 주문·내 문의에서 결과를 직접 확인하세요.',
  token_unavailable: '기기의 푸시 정보를 받지 못했습니다. 네트워크와 Google Play 서비스를 확인한 뒤 다시 시도해 주세요.',
};

export default function PushDevicePanel({ api, push }: { api: CustomerApi; push: DevicePush }) {
  // undefined는 아직 모르는 상태다. 등록 안 됨과 구분해 표시한다.
  const [state, setState] = useState<PushDevices>();
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState('');
  const active = useRef(false);
  const lock = useRef(false);
  const run = useCallback(async (action?: () => Promise<string>) => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setMessage('');
    let result = '';
    try { if (action) result = await action(); }
    catch (error) {
      result = error instanceof CustomerApiError ? error.code === 'conflict'
        ? '다른 계정에 등록된 기기입니다. 그 계정에서 등록을 해제하거나 로그아웃한 뒤 다시 시도해 주세요.' : error.message
        : reasons[(error as Error).message] ?? '기기 등록을 처리하지 못했습니다. 다시 시도해 주세요.';
    }
    try { const value = await api.pushDevices(); if (active.current) setState(value); }
    catch { if (active.current) setState(undefined); }
    lock.current = false;
    if (active.current) { setMessage(result); setBusy(false); }
  }, [api]);
  useEffect(() => { active.current = true; void run(); return () => { active.current = false; }; }, [run]);
  const remove = (id: string) => run(async () => { await api.removePushDevice(id); return '기기 등록을 해제했습니다.'; });
  const register = () => run(async () => {
    const { installationId, token } = await push.acquire();
    await api.registerPushDevice(installationId, token);
    return '이 기기를 등록했습니다.';
  });
  const button = (label: string, action: () => Promise<void>) =>
    <Pressable key={label} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: busy }}
      disabled={busy} onPress={() => void action()} style={{ padding: 12, opacity: busy ? 0.5 : 1 }}>
      <Text>{label}</Text>
    </Pressable>;
  const mine = state?.devices.find(item => item.current);
  const others = state?.devices.filter(item => !item.current) ?? [];
  return <View>
    <Text>이 기기 푸시 등록 · {state ? mine ? '등록됨' : '등록 안 됨' : busy ? '확인 중' : '확인하지 못함'}</Text>
    <Text>등록해도 푸시 수신 동의를 켜야 알림 대상이 됩니다. 로그아웃하면 다시 등록해야 합니다.</Text>
    {state && !state.available ? <Text>서버의 푸시 등록 기능이 꺼져 있습니다. 주문·내 문의에서 결과를 직접 확인하세요.</Text> : null}
    {mine ? button('이 기기 등록 해제', () => remove(mine.id)) : state?.available ? button('이 기기 등록', register) : null}
    {others.length ? <Text>다른 로그인에 등록된 기기 {others.length}대</Text> : null}
    {others.map((item, index) => button(`다른 기기 ${index + 1} 등록 해제`, () => remove(item.id)))}
    {button('등록 상태 다시 확인', () => run())}
    {message ? <Text accessibilityRole="alert">{message}</Text> : null}
  </View>;
}
