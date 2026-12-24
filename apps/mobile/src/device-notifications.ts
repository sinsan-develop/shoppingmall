import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import { isRemoteNotice } from './device-push-core';
import { createDeviceNotifications } from './device-notifications-core';

export const enableMockNotifications = __DEV__ && process.env.EXPO_PUBLIC_ENABLE_MOCK_NOTIFICATIONS === '1';

Notifications.setNotificationHandler({
  handleNotification: async notification => {
    const ownMock = enableMockNotifications && notification.request.identifier === 'owoolmall-development-mock' &&
      notification.request.content.data?.kind === 'development-mock';
    const show = ownMock || isRemoteNotice(notification.request);
    return { shouldPlaySound: false, shouldSetBadge: false, shouldShowBanner: show, shouldShowList: show };
  },
});

export const deviceNotifications = createDeviceNotifications(Notifications, Platform.OS, enableMockNotifications);
