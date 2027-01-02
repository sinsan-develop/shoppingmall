# 매뉴얼 작성 중 찾은 제품 문제 (2027-01-02)

[사용자 매뉴얼](../manuals/README.md)을 화면 소스와 대조하며 찾은 문제입니다. 신산님 지시로 2027-01-02에 66건을 모두 고치고 매뉴얼도 새 동작에 맞췄습니다. 아래 목록은 고치기 전의 상태이며, 줄 번호도 그때 기준입니다.

## 처리 결과

- 66건 모두 처리했습니다. DB 구조, URL, 권한은 바꾸지 않았습니다. 바뀐 API와 결정은 [설계 변경 기록](../design_change.md)의 '매뉴얼 작성 중 찾은 문제 66건 수정'에 있습니다.
- 정책은 그대로 두고 안내만 바꾼 것:
  - 판매중지를 승인하면 결제대기 주문의 예약도 전처럼 취소됩니다. 대신 그 뒤에는 결제가 시작되지 않고 까닭이 나옵니다.
  - 역할을 바꾸는 기능은 만들지 않았습니다. 로그아웃한 뒤 구매자로 다시 로그인하라고 안내합니다.
- 고치면서 달라지는 점:
  - 예전에 반려한 환불의 사유도 고객에게 보입니다.
  - 예전에 승인된 판매자 배송 불가 구간에 관리자 구간이 섞여 있으면 저절로 빠지지 않습니다. 판매자가 새로 요청해야 합니다.

## 이번에 찾았지만 고치지 않은 것

- 판매중지를 승인하는 순간 같은 상품의 예약이 계속 바뀌면, 다섯 번 다시 시도한 뒤 서버 오류(500)가 됩니다(`apps/api/src/catalog/product-sale-stops.ts:141`). 다시 승인하면 됩니다. 전부터 있던 드문 경우입니다.
- 다른 고객의 예약이 끝나거나 풀려서 살 수 있게 됐을 때는 재입고 알림이 가지 않습니다. 재고가 늘었을 때만 갑니다.

- 기준: main `6071d7c`의 소스. 화면을 실행해 재현하지는 않았습니다.
- 아래 "먼저 볼 것"은 담당 어울이 소스를 다시 읽어 확인했습니다. 나머지는 작성자와 별도 검토자가 소스에서 확인한 것입니다.

## 먼저 볼 것

1. 관리자가 출고 정정으로 처음 SHIPPED로 바꾼 주문은 고객이 구매확정도 클레임도 할 수 없습니다. 두 기능 모두 판매자의 출고 처리 기록(`MARK_SHIPPED`)만 인정합니다.
2. 출고 전 환불이 '환불 처리 중'에서 멈추면 관리자 화면에 다시 실행하는 버튼이 없습니다.
3. 결제대기 주문이 있는 예약을 풀거나 취소하면 까닭을 알리지 못하고 서버 오류(500)가 됩니다.
4. 결제대기 주문이 있는 탭에서 다른 주문을 조회하면 장바구니가 기억하던 주문이 바뀝니다. 새 탭에서는 결제를 이어 갈 수 없습니다.
5. 프로모션 할인율 일부(예: 1.1%)가 소수 계산 오차로 거절될 수 있습니다.

## 고객 웹

- apps/web/app/page.tsx:19 — 로그인한 뒤에도 홈에는 '로그인'만 보입니다. 홈과 내 계정에 장바구니 메뉴가 없어 고객이 /cart 주소를 직접 적어야 합니다.
- apps/web/app/products/[productId]/page.tsx:56, apps/web/app/cart/page.tsx:382 — 모의 결제가 되는 환경에서도 '주문·결제는 준비 중입니다', '결제 기능은 준비 중입니다'가 보여 주문할 수 없다고 오해하게 합니다.
- apps/web/app/products/[productId]/cart-controls.tsx:45 (서버 apps/api/src/checkout/customer-cart.ts:60-63) — 내가 재고를 예약 중이라 담기가 거절돼도 '상품 상태나 재고가 바뀌었습니다'로만 나와 고객이 까닭을 알 수 없습니다.
- apps/web/app/products/[productId]/cart-controls.tsx:49-50 — 연결이 끊기면 브라우저가 만든 영문 오류가 그대로 보입니다.
- apps/web/app/products/[productId]/cart-controls.tsx:44, engagement-controls.tsx:40, apps/web/app/cart/page.tsx:537 — '구매자 역할로 전환'하라고 안내하지만 웹에는 역할을 바꾸는 기능이 없습니다. 로그아웃하고 다시 로그인해야 합니다.
- apps/web/app/products/[productId]/customer-reviews.tsx:22 — 신고 사유에 빈칸만 적고 누르면 아무 안내 없이 무시됩니다.
- apps/web/app/products/[productId]/questions.tsx:35·77, customer-reviews.tsx:30·72 — 불러오기에 실패해도 '공개된 문의가 없습니다', '공개된 리뷰가 없습니다'가 함께 보여 정말 없는 것으로 오해하게 합니다.
- apps/api/src/customer/engagement.ts:170 — 재입고 신청을 받을 때 다른 고객이 예약한 수량을 빼지 않습니다. 상품 화면은 품절인데 신청이 거절되고 '저장하지 못했습니다'만 나옵니다.
- apps/web/app/account/customer/order-panel.tsx:122, apps/web/app/cart/page.tsx:150-163 — 결제대기 중에 내 주문 조회에서 다른 주문을 열면 장바구니가 기억하던 주문이 그 주문으로 바뀝니다. 이 기억은 탭에만 저장되므로 새 탭에서는 결제를 이어 갈 수 없습니다.
- apps/web/app/cart/page.tsx:555·608-612 — 예약 중 5초마다 상태를 다시 읽으면서 안내 문구를 지웁니다. 결제 거절이나 오류 안내를 읽기 전에 사라질 수 있습니다.
- apps/web/app/cart/page.tsx:259 — 취소 수량이 모두 0인 채 '환불 요청'을 누르면 아무 안내 없이 무시됩니다.
- apps/web/app/account/customer/customer-claims.tsx:68 — 접수 가능 수량을 모두 접수하면 접수 칸이 통째로 사라져 접수 성공 안내와 접수 ID를 볼 수 없습니다.
- apps/web/app/account/customer/customer-claims.tsx:229 (서버 apps/api/src/support/claims.controller.ts:57-61) — 사진이 깨졌거나 너무 커서 거절돼도 '같은 파일로 다시 시도'하라고 안내해 계속 실패합니다.
- apps/api/src/refunds/service.ts:75-78 — 이미 출고된 발송도 취소·환불 요청을 받습니다. 승인은 service.ts:255에서 막히므로 고객은 될 수 없는 요청을 하고 기다리게 됩니다.
- apps/api/src/refunds/repository.ts의 readCustomerRefundCase — 고객에게 반려 사유를 보내지 않습니다. 고객은 왜 반려됐는지 화면에서 알 수 없습니다.
- apps/api/src/orders/customer.controller.ts:102-104, apps/web/app/cart/coupon-text.ts:63 — 배송할 수 없는 지역이어도 '예약·가격·재고·혜택이 변경됐습니다'로 나와 배송지가 문제인 줄 모릅니다.
- apps/web/components/KakaoMockLogin.tsx:18, PgMockPayment.tsx:28 — http://127.0.0.1:9091이 아닌 주소로 열면 버튼은 보이지만 눌러도 아무 반응이 없습니다.
- apps/web/app/account/customer/page.tsx의 profile-message — 수신 설정 저장 결과가 화면 맨 아래(탈퇴 요청 아래)에 나와 저장됐는지 알기 어렵습니다.

## 앱·판매자

- apps/api/src/checkout/reservation-service.ts:283, apps/api/src/checkout/reservation.controller.ts:15-30: 결제 대기 주문이 있는 예약을 풀면 이 오류를 바꿔 주는 처리가 없어 서버 오류(500)가 됩니다. 앱에는 '서버 기능을 사용할 수 없습니다.'만 나와 고객이 까닭을 알 수 없습니다.
- apps/api/src/catalog/product-sale-stops.ts:106: 판매중지를 승인하면 결제 대기 주문의 예약까지 취소됩니다. 그 뒤 고객이 결제하면 '운영자 확인 필요'가 됩니다.
- apps/api/src/catalog/product-drafts.ts:565-570, apps/api/src/catalog/product-reviews.ts:42 부근: 승인 요청은 대표 사진이 2장 이상이어도 접수되지만 승인은 정확히 1장이어야 합니다. 판매자는 접수된 뒤에야 승인되지 않는 것을 알게 됩니다.
- apps/api/src/catalog/public-products.ts:61, apps/api/src/customer/engagement.ts:170: 남은 재고가 모두 예약 중이면 화면에는 0개와 재입고 신청 버튼이 나오지만 신청은 거절됩니다.
- apps/web/app/account/seller/support/page.tsx:54,150: '관리자 공개 승인 후 고객에게 보입니다'라고 안내하지만, 질문한 고객은 답변을 등록하면 바로 봅니다. 판매자가 검토 전이라고 잘못 알 수 있습니다.
- apps/api/src/support/questions.ts: 문의 상태 HIDDEN을 만드는 기능이 서버 어디에도 없습니다. 화면에 표시는 있지만 부적절한 문의를 숨길 수 없습니다.
- apps/web/app/account/seller/support/claims.tsx:146: 이미 결정된 클레임에 답해도 '동일 요청키의 다른 답변과 충돌했습니다'가 나와 까닭을 알 수 없습니다.
- apps/web/app/account/seller/support/claims.tsx, support/page.tsx:34: 클레임과 문의에 상품 이름이 나오지 않습니다. 문의에는 상품 번호만 나와 판매자가 상품을 따로 찾아야 합니다.
- apps/web/app/account/seller/support/page.tsx:53, claims.tsx:68: 답변 칸이 저장 뒤나 다른 건을 골랐을 때 비워지지 않아 엉뚱한 건에 답할 수 있습니다.
- apps/web/app/account/seller/orders/page.tsx:266: 환불 때문에 출고가 막혀도 '다른 처리로 상태가 변경되어…'만 나와 판매자가 환불 중인 것을 알기 어렵습니다.
- apps/web/app/account/seller/orders/page.tsx:137: 출고한 뒤 택배사가 cj_logistics 같은 영문 코드로 나옵니다.
- apps/web/app/account/seller/products/page.tsx:56,215: 사진을 올린 뒤에도 고른 파일이 남아 같은 사진을 두 번 올리기 쉽습니다.
- apps/web/app/account/seller/products/page.tsx:616, shipping/page.tsx:106: 결과 안내가 화면 맨 아래에만 나와 성공이나 실패를 놓치기 쉽습니다.
- apps/web/app/account/seller/products/page.tsx:117: 판매중지된 상품은 수정안이 초안이든 승인 대기든 '판매중지'로만 나와 수정안의 상태를 볼 수 없습니다.
- apps/web/app/account/seller/products/page.tsx:154: 공개된 상품의 수정안에도 초안 삭제 버튼이 나오지만 누르면 언제나 거절됩니다.
- apps/api/src/shipping/service.ts(getEffective), apps/web/app/account/seller/shipping/page.tsx:31: 요청 칸에 관리자의 배송 불가 구간까지 채워집니다. 그대로 보내면 판매자 구간으로 저장되어 관리자가 풀어도 남습니다.
- apps/mobile/src/CustomerApp.tsx:594: 고객 안내가 있으면 지연 사유가 앱에 나오지 않습니다. 웹에는 둘 다 나옵니다.
- apps/mobile/src/CustomerApp.tsx:590: 결제하지 않은 주문의 출고 상태가 PAYMENT_PENDING이라는 영문으로 나옵니다.
- apps/mobile/src/CustomerApp.tsx:534: 서버가 쿠폰을 거절한 까닭을 알려 주지만 앱은 공통 안내만 보여 줍니다.
- apps/mobile/src/CustomerApp.tsx:192 부근: 만든 주문을 앱 메모리에만 둡니다. 로그아웃하거나 앱을 다시 켜면 남은 시간이 있어도 결제를 이어서 할 수 없습니다.
- apps/mobile/src/CustomerApp.tsx:425-455: 로그인하지 않고 담기·찜·문의를 누르면 안내 없이 로그인 화면으로 가고, 로그인한 뒤 보던 상품으로 돌아오지 않습니다.
- apps/mobile/src/CustomerApp.tsx:121,451: 문의에 적던 글이 다른 상품을 열어도 남아 다른 상품에 잘못 보낼 수 있습니다.
- apps/mobile/src/CustomerApp.tsx:478,578,711: 읽는 중이거나 읽지 못했을 때도 '비어 있습니다', '없습니다'가 나와 내용이 없는 것으로 오해할 수 있습니다.
- apps/mobile/src/customer-api.ts:5,109: 비밀번호가 틀려도 '로그인이 만료되었습니다. 다시 로그인해 주세요.'가 나옵니다.
- apps/mobile/src/OrderSupport.tsx:59, apps/mobile/src/DeletionRequest.tsx:12: 확인 스위치 옆에 보이는 이름이 없어 무엇을 켜는지 알기 어렵습니다.

## 관리자

- apps/web/app/account/admin/promotions/page.tsx:87 - 할인율에 100을 곱할 때 소수 오차가 생깁니다(1.1, 2.3, 8.2, 0.29 등). 서버(api/src/promotions/admin-service.ts:33)가 정수가 아니라며 거절합니다. 화면은 0.01 단위를 허용하므로 관리자는 까닭을 알 수 없습니다.
- apps/web/app/account/admin/promotions/page.tsx:67-68 - 혜택 종류를 배송비 지원으로 바꿔도 금액이 3,000으로 바뀌지 않고 5,000으로 남습니다. 의도보다 큰 금액으로 등록될 수 있습니다.
- apps/web/app/account/admin/promotions/page.tsx의 새 버전 입력과 api/src/promotions/admin-service.ts:164 - 새 버전에서 혜택 종류를 고를 수 있지만 서버는 종류가 바뀌면 항상 거절합니다.
- apps/web/app/account/admin/promotions/page.tsx:201 - 코드 중복이나 같은 고객 중복 지급도 '한도·중지 상태가 바뀌었습니다'로 나와 잘못된 원인을 찾게 됩니다.
- apps/web/app/account/admin/promotions/page.tsx - 목록에 공개 코드와 최대 혜택액이 나오지 않습니다. 코드도 직접 지급 한도도 없는 프로모션을 경고 없이 만들 수 있습니다.
- apps/api/src/checkout/reservation-service.ts:303과 apps/web/app/account/admin/proposals/page.tsx - 이미 취소된 예약을 다시 취소하면 성공 안내가 나오지만 새 사유는 저장되지 않습니다.
- apps/api/src/checkout/reservation-service.ts:306 - 결제를 기다리는 주문이 있어 예약을 취소할 수 없다는 오류가 controller에서 처리되지 않아 500이 됩니다. 관리자는 주문 때문이라는 것을 알 수 없습니다.
- apps/api/src/catalog/controller.ts:565 approveProposal - 재고가 남은 옵션을 뺀 수정안 등 일부 거절 사유가 처리되지 않아 500이 됩니다. 화면에는 일반 실패 안내만 나오고 목록도 새로 고쳐지지 않습니다.
- apps/web/app/account/admin/catalog/page.tsx:26 - '상품 등록 화면은 다음 단계에서 연결합니다'가 남아 있습니다. 상품 등록은 이미 판매자 화면에 있어 헷갈립니다.
- apps/web/app/account/admin/home/page.tsx:214 - 공개에서 빠지는 항목이 영문 종류와 긴 번호로만 나와 무엇이 빠지는지 알기 어렵습니다.
- apps/web/app/account/admin/home/page.tsx:199, 337 - '서버 내용 다시 불러오기'와 과거 공개본 복원이 확인 없이 실행돼 저장하지 않은 편집이 사라집니다.
- apps/api/src/home/repository.ts:36 - 숨긴 메뉴의 연결 대상이 잘못됐어도 미리보기에는 hidden으로만 나오고 공개할 때 거절됩니다.
- apps/web/app/account/admin/monitoring/page.tsx:90과 apps/api/src/monitoring/repository.ts:109-114 - 화면은 클레임이 기간 내 접수 기준이라고 하지만 클레임 목록은 기간을 무시합니다. 반려나 환불 완료로 걸러도 목록은 항상 비어 있습니다.
- apps/web/app/account/admin/monitoring/page.tsx - 다른 관리자 화면과 달리 내 계정으로 가는 링크가 없습니다.
- apps/web/app/account/admin/fulfillment/page.tsx:173-174 - CANCELLED 발송 주문에도 정정 양식이 나오는데 선택지에 CANCELLED가 없어 다른 상태가 골라져 보입니다. 저장하면 항상 거절됩니다.
- apps/web/app/account/admin/fulfillment/page.tsx의 '최종 변경일' - 세계 표준시 날짜를 잘라 보여 줍니다. 한국 시각 오전 9시 전에 바꾸면 전날 날짜로 나옵니다.
- apps/web/app/account/admin/fulfillment/page.tsx:334와 apps/api/src/fulfillment/service.ts:507-510 - 환불이 진행 중이라 SHIPPED 정정이 막혀도 '다른 처리로 상태가 변경되어'로 나와 원인을 알 수 없습니다.
- apps/web/app/account/admin/fulfillment/page.tsx:198-204 - 서버가 사건 시각을 보내지만 사건 이력에 표시하지 않습니다.
- apps/api/src/support/claims.ts:64, 473과 support/confirmations.ts:38 - 판매자의 출고 처리 기록만 인정합니다. 관리자가 처음으로 SHIPPED로 정정한 주문은 고객이 구매확정도 클레임도 할 수 없습니다.
- apps/api/src/refunds/service.ts:172-173과 refunds/repository.ts:82 - 환불 조회 날짜를 세계 표준시로 계산하고 종료일을 빼고 찾습니다. 시작일과 종료일이 같으면 실패하고, 하루 조회가 한국 시각 오전 9시 기준으로 밀립니다.
- apps/web/app/account/admin/refunds/page.tsx:102 이후 - '환불 처리 중'에서 멈춘 출고 전 환불을 다시 실행하는 버튼이 없습니다. 화면을 떠나면 관리자가 이어서 처리할 수 없습니다.
- apps/web/app/account/admin/refunds/page.tsx:127 - 처리 이력의 시스템 사유가 영문 그대로 나옵니다. 클레임 화면은 우리말로 바꿔 보여 줍니다.
- apps/web/app/account/settlement-page.tsx의 완료·수수료·정정 저장 - 연결이 끊기면 브라우저의 영문 오류가 그대로 나오고, 저장됐는지 확인하라는 안내가 없습니다.
