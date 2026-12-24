# M18 PG 모의 결제 브라우저·앱 복귀 실행 계획

- 승인: 2026-12-24 신산님 '계약안 승인'. 정본 계약은 [S7 PG mock 복귀 계약](../../design/S7_PG_MOCK_RETURN_CONTRACT_PROPOSAL.md)이다.
- 방식: 실패하는 시험을 먼저 확인하고 구현한다. DB migration·새 패키지·앱 권한·기존 결제 processor 기준은 바꾸지 않는다.

## 계약에서 정하지 않은 세부 결정

- 오류 구분: 거래를 찾지 못함·만료·증명 불일치·다른 세션은 모두 409로 답한다. 401은 앱에서 로그아웃 처리를 일으키므로 고객 세션이 없을 때만 쓴다.
- 살아 있는 거래와 충돌하면 409 `{status:'transaction_active',expiresAt}`, 저장된 결과가 있으면 409 `{status:'reconcile_required',attemptId}`로 답한다.
- manifest에 없는 고객은 403, 등록되지 않은 상품이 든 주문은 404다. 0원·만료·결제 완료 주문은 409다.
- Android 결제창은 선택 뒤 자동으로 앱을 열고, 브라우저가 막을 때를 위해 '앱으로 돌아가기' 링크도 보인다.
- DB 연결 주소는 루프백만 허용한다.

## 순서

1. 서버 `apps/api/src/payments/pg-mock-{gate,registry,service,controller}.ts`. 결제 시도 생성은 기존 `payments/service.ts`에 PG용 함수를 더한다. 시작 전 설정 검사는 `main.ts`에서 한다.
   - 시험: `pg-mock-gate`, `pg-mock-registry`, `pg-mock-http-db`(PG15 전용).
2. 웹 `lib/pg-mock-client.ts`, `components/PgMockPayment.tsx`, `/payments/pg-mock/{authorize,return}`, 장바구니 결제 영역.
   - 시험: `pg-mock-client`, 장바구니 화면.
3. 앱 `src/pg-mock-{core,bridge}.ts`, `src/PgMockPayment.tsx`, `CustomerApi`, `CustomerApp`.
   - 시험: `pg-mock`, `customer-screen`.
4. 전체 시험·형식 검사·린트·빌드.
5. 격리 검증: WSL 자원 이름 `shoppingmall-m18-20261224-*`, 실행 ID `a0180018`, DB `shoppingmall_s7_pg_a0180018`, 포트 9091·9092·5580·8081. 웹은 ego-browser, 앱은 전용 AVD `m18`을 쓴다.
   - 정상 결제, 거절, 지연, 취소, 실패, 창 닫힘, 응답 유실 뒤 재확인, 저장된 결과 재확인, 다른 세션·중복 완료를 확인한다.
6. 만든 자원 정리, `WORK_STATUS.md` 기록.
