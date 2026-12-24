# M17 원격 푸시 기기등록·상태·해제 실행 계획

- 승인: 2026-12-24 신산님 '계약안 승인'. 근거는 `docs/design/S7_FIVE_ITEMS_COMPLETION_SCOPE_PROPOSAL.md` 2절과 아래 추가 기준 3개다.
- 제외: Expo·Firebase 계정/키 생성, 실제 발송·수신, 공유 DB 적용, 배포, 실기기.

## 승인된 추가 기준

1. 로그아웃하거나 세션이 끝난 기기에는 보내지 않는다. 다시 로그인하면 고객이 직접 다시 등록한다.
2. 푸시 동의와 기기 등록은 따로 둔다. 앱에서 동의를 켤 수 있으나 자동으로 켜지 않는다.
3. 다른 계정의 살아 있는 등록은 옮기지 않고 거부(409)한다. 그 계정에서 해제하거나 세션이 끝난 뒤 등록한다.

## 저장 (`0028_push_devices.sql`, 추가만 함)

- `push_devices`: 계정·세션·설치 ID·provider/platform·token SHA-256·암호문·상태. token/세션/계정별 설치 ID마다 활성 등록은 1개다. 비활성 이력은 남기되 암호문은 지운다.
- `push_deliveries`: 알림 job과 기기마다 1건. `PENDING → TICKETED → RECEIPT_OK | FAILED | UNKNOWN`. ticket이 있는 기기에는 재시도 때 다시 보내지 않는다.
- 암호화: AES-256-GCM, `PUSH_TOKEN_ENCRYPTION_KEY`(base64 32바이트), 계정 ID를 인증 데이터로 묶는다. 키가 없으면 등록은 503이다.

## 서버

- `GET /customer/push-devices` → `{available, devices:[{id,provider,platform,registeredAt,current}]}`. token·해시·설치 ID는 응답에 없다.
- `POST /customer/push-devices` `{provider:'expo',platform:'android',installationId,token}`, `DELETE /customer/push-devices/:id`. 기존 세션·Origin·본인 확인을 쓴다.
- 알림 접수는 실제 활성 기기·세션을 조회해 push 대상 여부를 정한다. 그래서 이 코드는 0028을 먼저 적용한 DB에서만 실행한다.
- `PUSH_MODE=disabled`(기본) 또는 `expo`. `expo`는 암호화 키와 `PUSH_ACCESS_TOKEN`이 필요하다. `PUSH_API_ORIGIN`은 개발 환경의 루프백 주소만 허용한다. mock 알림 worker와 동시에 켤 수 없다.
- 발송 직전에 원본 사건·재입고 상태·동의·세션·기기를 다시 확인한다. HTTP 호출 중에는 DB transaction을 열어 두지 않는다.
- 429/5xx/시간 초과/연결 실패는 기존 재시도(1분, 5분, 최대 3회), 그 밖의 4xx는 영구 실패다. `DeviceNotRegistered`는 기기를 비활성화한다. 결과(receipt)는 15분 뒤부터 확인하고 24시간이 지나면 `UNKNOWN`이다.
- 보낸 뒤 기록이 실패하면 1초 간격으로 최대 4번 다시 기록한다. 기록 실패가 곧 중복 발송으로 이어지지 않게 하려는 것이다.
- 한계: 응답을 잃은 발송은 재시도 때 중복될 수 있다(최소 1회 전달). ticket/receipt 수락은 실제 수신 증거가 아니다.

## 앱

- 권한 확인 → 설정 확인(`EXPO_PUBLIC_EAS_PROJECT_ID`) → 기기 token → 서버 등록. 앱 시작 때 권한을 요청하거나 자동 등록하지 않는다. 설정이 없으면 그대로 알리고 가짜 token을 만들지 않는다.
- 차단 해제 권한은 `ACCESS_NETWORK_STATE`, `WAKE_LOCK`, `RECEIVE_BOOT_COMPLETED`, `com.google.android.c2dm.permission.RECEIVE` 4개뿐이다.
- 알림을 누르면 허용된 화면(`orders`, `engagement`)만 연다.

## 완료 기준

실패 테스트 확인 → 통과, 전체 테스트·타입·린트·빌드, 격리 PG15에서 API·발송 시험(루프백 공급자), 에뮬레이터에서 설정 부족 안내·상태·해제 확인. Expo·Firebase 설정 전까지 M17은 [1]이다.
