export type NoticeScreen = 'orders' | 'engagement';
export type PushDeviceToken = { installationId: string; token: string };
export type DevicePush = {
  acquire(): Promise<PushDeviceToken>;
  onOpen(listener: (screen: NoticeScreen) => void): () => void;
};
type Response = { notification: { request: { content: { data?: unknown }; trigger: unknown } } };
type NativePort = {
  AndroidImportance: { NONE: number; DEFAULT: number };
  getPermissionsAsync(): Promise<{ granted: boolean; status: string }>;
  getNotificationChannelAsync(id: string): Promise<{ importance: number } | null>;
  setNotificationChannelAsync(id: string, value: { name: string; importance: number }): Promise<unknown>;
  getExpoPushTokenAsync(input: { projectId: string }): Promise<{ data: string }>;
  getLastNotificationResponse(): Response | null;
  clearLastNotificationResponse(): void;
  addNotificationResponseReceivedListener(listener: (response: Response) => void): { remove(): void };
};
type Options = { platform: string; projectId: string | undefined; createId: () => string; timeoutMs?: number;
  installation: { read(): Promise<string | null>; write(value: string): Promise<void> } };

const channelId = 'owoolmall-notices';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** 알림 내용은 바깥에서 오므로 정해 둔 화면 이름만 받는다. */
export function notificationScreen(data: unknown): NoticeScreen | undefined {
  const screen = data && typeof data === 'object' ? (data as { screen?: unknown }).screen : undefined;
  return screen === 'orders' || screen === 'engagement' ? screen : undefined;
}
export function isRemoteNotice(request: Response['notification']['request']): boolean {
  return (request.trigger as { type?: unknown } | null)?.type === 'push' && notificationScreen(request.content.data) !== undefined;
}

async function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(Error('timeout')), ms); })]);
  } finally { clearTimeout(timer); }
}

export function createDevicePush(native: NativePort, { platform, projectId, createId, installation, timeoutMs = 30_000 }: Options): DevicePush {
  return {
    /** 권한을 묻지 않는다. 설정이 없으면 token을 지어내지 않고 실패로 알린다. */
    async acquire() {
      if (platform !== 'android') throw Error('setup_required');
      if (!(await native.getPermissionsAsync()).granted) throw Error('permission_required');
      const channel = await native.getNotificationChannelAsync(channelId);
      if (channel?.importance === native.AndroidImportance.NONE) throw Error('permission_required');
      if (!projectId || !uuid.test(projectId)) throw Error('setup_required');
      if (!channel) await native.setNotificationChannelAsync(channelId, { name: '주문·재입고 알림', importance: native.AndroidImportance.DEFAULT });
      let installationId = await installation.read();
      if (!installationId || !uuid.test(installationId)) { installationId = createId(); await installation.write(installationId); }
      let token: string;
      try { token = (await within(native.getExpoPushTokenAsync({ projectId }), timeoutMs)).data; }
      catch (error) {
        const { code, message } = error as { code?: unknown; message?: unknown };
        throw Error(code === 'ERR_NOTIFICATIONS_NO_EXPERIENCE_ID' || /FirebaseApp|google-services/i.test(String(message)) ? 'setup_required' : 'token_unavailable');
      }
      if (!/^Expo(nent)?PushToken\[[A-Za-z0-9_-]+\]$/.test(token)) throw Error('token_unavailable');
      return { installationId, token };
    },
    onOpen(listener) {
      const open = (response: Response | null) => {
        const request = response?.notification.request;
        const screen = request && isRemoteNotice(request) ? notificationScreen(request.content.data) : undefined;
        if (screen) { native.clearLastNotificationResponse(); listener(screen); }
      };
      open(native.getLastNotificationResponse());
      const subscription = native.addNotificationResponseReceivedListener(open);
      return () => subscription.remove();
    },
  };
}
