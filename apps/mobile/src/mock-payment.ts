/** 모의 결제 버튼은 개발 빌드에서만 보인다. 배포용 빌드는 설정이 있어도 켜지 않는다. */
export const enableMockPayment = __DEV__ && process.env.EXPO_PUBLIC_ENABLE_MOCK_PAYMENT === '1';
