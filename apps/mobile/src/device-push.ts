import { Platform } from 'react-native';
import { randomUUID } from 'expo-crypto';
import { File, Paths } from 'expo-file-system';
import * as Notifications from 'expo-notifications';
import { createDevicePush } from './device-push-core';

const installationFile = () => new File(Paths.document, 'push-installation-id');

export const devicePush = createDevicePush(Notifications, {
  platform: Platform.OS, projectId: process.env.EXPO_PUBLIC_EAS_PROJECT_ID, createId: randomUUID,
  installation: {
    async read() { const file = installationFile(); return file.exists ? (await file.text()).trim() : null; },
    async write(value) { installationFile().write(value); },
  },
});
