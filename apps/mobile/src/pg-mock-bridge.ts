import * as Crypto from 'expo-crypto';
import { Linking } from 'react-native';
import type { CustomerApi } from './customer-api';
import { sha256, subscribeUrls } from './kakao-mock-bridge';
import { createPgMockFlow, type PgMockFlow } from './pg-mock-core';

export type PgMockBridge = { flow: PgMockFlow; subscribe: (handler: (url: string) => void) => () => void };
export const enablePgMock = __DEV__ && process.env.EXPO_PUBLIC_ENABLE_PG_MOCK_BROWSER === '1';
export function createPgMockBridge(api: CustomerApi): PgMockBridge {
  return { subscribe: subscribeUrls, flow: createPgMockFlow({ api, randomBytes: () => Crypto.getRandomBytes(32),
    createKey: Crypto.randomUUID, digest: sha256, openUrl: url => Linking.openURL(url) }) };
}
