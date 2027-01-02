import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, KeyboardAvoidingView, Pressable, SafeAreaView, ScrollView, StatusBar, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import OrderSupport from './OrderSupport';
import { authorName, couponRefusal, koreaTime, maskedPhone, paymentStatusName, questionStatusName, reservationStatusName } from './korean';
import AccountRequest from './AccountRequest';
import DeletionRequest from './DeletionRequest';
import CatalogHome from './CatalogHome';
import DeviceNotificationPanel from './DeviceNotificationPanel';
import PushDevicePanel from './PushDevicePanel';
import type { DevicePush, NoticeScreen } from './device-push-core';
import { usePgMock } from './use-pg-mock';
import { KakaoMockLogin } from './KakaoMockLogin';
import type { DeviceNotifications } from './device-notifications-core';
import { CustomerApi, CustomerApiError, type Address, type AddressInput, type CartItem, type Order, type OrderSummary,
  type Preferences, type Product, type ProductSummary, type Question, type Quote, type Reservation,
  type Favorite, type RestockSubscription, type CouponSelector, type HeldCoupon, type PromotionQuote, type OrderInput,
  type RefundCase, type RefundInput, type PickAttachment, type ProductFilters, type CatalogCategory, type CatalogSeller,
  type HomeContent, type HomeTarget, type HomeEventResult } from './customer-api';

const won = (amount: number) => `${amount.toLocaleString('ko-KR')}원`;
const orderNames: Record<string, string> = { PENDING_PAYMENT: '결제 대기', PAID: '결제 완료', EXPIRED: '결제 시간 만료' };
const fulfillmentNames: Record<string, string> = { PAYMENT_PENDING: '결제 대기', READY: '출고 준비', PACKING: '포장 중', DELAYED: '출고 지연',
  SHIPPED: '출고 완료', CANCELLED: '취소됨' };
const refundNames: Record<string, string> = { REQUESTED: '요청 접수', APPROVED: '환불 승인', PROCESSING: '환불 처리 중',
  REFUNDED: '환불 완료', REJECTED: '요청 반려', REVIEW_REQUIRED: '운영자 확인 필요' };
const sortNames = { latest: '최신순', price_asc: '낮은 가격순', price_desc: '높은 가격순' };
const orderLabel = ({ productSummary, createdAt, payableWon }: OrderSummary) => `${productSummary.productName} ${productSummary.optionName}${
  productSummary.lineCount > 1 ? ` 외 ${productSummary.lineCount - 1}개 품목` : ''} · ${koreaTime(createdAt)} · ${won(payableWon)}`;
type Screen = 'home' | 'event' | 'products' | 'product' | 'login' | 'signup' | 'reset' | 'cart' | 'orders' | 'profile' | 'questions' | 'engagement';
type AddressText = Omit<AddressInput, 'isDefault'>;
const initialAddress: AddressText = { label: '', recipientName: '', phone: '', postalCode: '', line1: '', line2: '' };
const addressFields = [['label', '배송지 이름', 40], ['recipientName', '받는 사람', 80], ['phone', '연락처', 20],
  ['postalCode', '우편번호', 5], ['line1', '주소', 200], ['line2', '상세 주소', 200]] as const;
/** 서버와 같은 기준으로 먼저 확인해 고칠 칸을 알려 준다. 최종 판단은 서버가 한다. */
function addressProblem(input: AddressText) {
  for (const [field, label, limit] of addressFields) {
    const value = input[field].trim();
    if (!value && field !== 'line2') return `'${label}' 칸을 입력해 주세요.`;
    if (field === 'postalCode' && !/^\d{5}$/.test(value)) return '우편번호는 숫자 5자리로 입력해 주세요.';
    if (field === 'phone' && !/^0\d{1,2}-?\d{3,4}-?\d{4}$/.test(value)) return '연락처는 010-1234-5678처럼 입력해 주세요.';
    if (value.length > limit) return `'${label}' 칸은 ${limit}자까지 입력할 수 있습니다.`;
  }
}
function Button({ label, onPress, disabled = false }: { label: string; onPress: () => void; disabled?: boolean }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }}
    disabled={disabled} onPress={onPress} style={[styles.button, disabled ? styles.disabled : undefined]}>
    <Text style={styles.buttonText}>{label}</Text></Pressable>;
}
function Field({ label, value, onChange, secret = false, numeric = false, disabled = false }: {
  label: string; value: string; onChange: (value: string) => void; secret?: boolean; numeric?: boolean; disabled?: boolean;
}) {
  return <View style={styles.field}><Text>{label}</Text><TextInput accessibilityLabel={label}
    value={value} onChangeText={onChange} editable={!disabled} secureTextEntry={secret} autoCapitalize="none"
    autoCorrect={false} keyboardType={numeric ? 'number-pad' : 'default'} style={styles.input} /></View>;
}

export default function CustomerApp({ api, enableMockPayment = false, imageOrigin, pickAttachment, notifications, enableMockNotifications = false, kakaoMock, pgMock, push }: {
  api: CustomerApi; enableMockPayment?: boolean; imageOrigin?: string; pickAttachment?: PickAttachment;
  notifications?: DeviceNotifications; enableMockNotifications?: boolean;
  kakaoMock?: import('./kakao-mock-bridge').KakaoMockBridge; pgMock?: import('./pg-mock-bridge').PgMockBridge; push?: DevicePush;
}) {
  const [screen, setScreen] = useState<Screen>('products');
  const [signedIn, setSignedIn] = useState(false);
  const [resumeProduct, setResumeProduct] = useState(false);
  const [noticeScreen, setNoticeScreen] = useState<NoticeScreen>();
  useEffect(() => push?.onOpen(setNoticeScreen), [push]);
  const authGeneration = useRef(0);
  const cancelKakao=useRef<(()=>Promise<void>)|undefined>(undefined);
  const kakaoReady=useCallback((cancel:(()=>Promise<void>)|undefined)=>{cancelKakao.current=cancel;},[]);
  const kakaoBegin=useCallback(()=>{if(lock.current)return false;authGeneration.current++;return true;},[]);
  const kakaoSignedIn=useCallback(()=>{authGeneration.current++;setSignedIn(true);setEmail('');setPassword('');setScreen('products');},[]);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [message, setMessage] = useState('');
  const [query, setQuery] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [filters, setFilters] = useState<ProductFilters>({});
  const [appliedFilters, setAppliedFilters] = useState<ProductFilters>({});
  const [categories, setCategories] = useState<CatalogCategory[]>([]);
  const [sellers, setSellers] = useState<CatalogSeller[]>([]);
  const [catalogError, setCatalogError] = useState('');
  const [taxonomyBusy, setTaxonomyBusy] = useState(false);
  const taxonomyLoading = useRef(false);
  const [home, setHome] = useState<HomeContent>();
  const [homeEvent, setHomeEvent] = useState<HomeEventResult>();
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [products, setProducts] = useState<ProductSummary[]>();
  const [product, setProduct] = useState<Product>();
  const [quantity, setQuantity] = useState('1');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [cart, setCart] = useState<CartItem[]>();
  const [quote, setQuote] = useState<Quote>();
  const [reservation, setReservation] = useState<Reservation>();
  const [payable, setPayable] = useState<number>();
  const [coupon, setCoupon] = useState('');
  const [goodsGrantId, setGoodsGrantId] = useState('');
  const [coupons, setCoupons] = useState<HeldCoupon[]>([]);
  const [shippingChoices, setShippingChoices] = useState<Record<string, CouponSelector | undefined>>({});
  const [appliedPromotion, setAppliedPromotion] = useState<PromotionQuote>();
  const [addresses, setAddresses] = useState<Address[]>();
  const [addressId, setAddressId] = useState('');
  const [address, setAddress] = useState<AddressText>({ ...initialAddress });
  const [defaultChoice, setDefaultChoice] = useState<boolean>();
  const [editingAddressId, setEditingAddressId] = useState('');
  const [removingAddressId, setRemovingAddressId] = useState('');
  const [order, setOrder] = useState<Order>();
  const pg = usePgMock(pgMock, paid => {
    if (paid.id !== order?.id) return;
    // 확정된 주문은 장바구니의 결제 대기 자리에서 내리고 주문·배송에서 찾게 한다
    if (paid.status === 'PENDING_PAYMENT') setOrder(paid);
    else { setOrder(undefined); setLookupId(paid.id); }
    if (screen === 'cart') void run(refreshCheckout);
  });
  const clearPg = pg.invalidate;
  const [viewedOrder, setViewedOrder] = useState<Order>();
  const [orders, setOrders] = useState<OrderSummary[]>();
  const [orderCursor, setOrderCursor] = useState<string | null>(null);
  const [lookupId, setLookupId] = useState('');
  const [preferences, setPreferences] = useState<Preferences>();
  const [questionText, setQuestionText] = useState('');
  const [questions, setQuestions] = useState<Question[]>();
  const [questionCursor, setQuestionCursor] = useState<string | null>(null);
  const [question, setQuestion] = useState<Question>();
  // undefined는 아직 모르는 상태다. 빈 목록과 구분해 표시한다.
  const [favorites, setFavorites] = useState<Favorite[]>();
  const [restocks, setRestocks] = useState<RestockSubscription[]>();
  const [refundCases, setRefundCases] = useState<RefundCase[]>([]);
  const [refundsReady, setRefundsReady] = useState(false);
  const [refundShipmentId, setRefundShipmentId] = useState('');
  const [refundQuantities, setRefundQuantities] = useState<Record<string, string>>({});
  const [refundReason, setRefundReason] = useState('');
  const [refundReasonCode, setRefundReasonCode] = useState<RefundInput['reasonCode']>('customer_request');
  const [refundRetry, setRefundRetry] = useState<RefundInput>();
  const clearPrivate = useCallback(() => {
    authGeneration.current += 1; clearPg();
    setSignedIn(false); setResumeProduct(false); setEmail(''); setPassword(''); setCart(undefined); setQuote(undefined); setReservation(undefined);
    setPayable(undefined); setCoupon(''); setAddresses(undefined); setAddressId(''); setAddress({ ...initialAddress });
    setDefaultChoice(undefined); setEditingAddressId(''); setRemovingAddressId('');
    setGoodsGrantId(''); setCoupons([]); setShippingChoices({}); setAppliedPromotion(undefined);
    setOrder(undefined); setViewedOrder(undefined); setOrders(undefined); setLookupId(''); setQuestions(undefined); setQuestionCursor(null); setQuestion(undefined); setQuestionText('');
    setPreferences(undefined);
    setFavorites(undefined); setRestocks(undefined);
    setRefundCases([]); setRefundsReady(false); setRefundShipmentId(''); setRefundQuantities({});
    setRefundReason(''); setRefundReasonCode('customer_request'); setRefundRetry(undefined);
    setScreen('login');
  }, [clearPg]);
  useEffect(() => {
    api.onSessionExpired = clearPrivate;
    return () => { api.onSessionExpired = undefined; };
  }, [api, clearPrivate]);
  useEffect(() => {
    let active = true;
    const generation = authGeneration.current;
    void api.me(false).then(actor => {
      if (!active || generation !== authGeneration.current) return;
      if (actor.role === 'customer') setSignedIn(true);
      else clearPrivate();
    }).catch(error => {
      if (!active || generation !== authGeneration.current) return;
      // Anonymous startup keeps public browsing available; private screens still require login.
      if (!(error instanceof CustomerApiError && error.code === 'unauthorized')) {
        setMessage('로그인 상태를 확인하지 못했습니다. 로그인 후 다시 확인해 주세요.');
      }
    });
    return () => { active = false; };
  }, [api, clearPrivate]);

  const run = useCallback(async (task: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setMessage('');
    try { await task(); }
    catch (error) { setMessage(error instanceof CustomerApiError ? error.message : '처리를 완료하지 못했습니다. 다시 확인해 주세요.'); }
    finally { lock.current = false; setBusy(false); }
  }, []);
  const loadTaxonomy = useCallback(async () => {
    if (taxonomyLoading.current) return;
    taxonomyLoading.current = true; setTaxonomyBusy(true);
    setCatalogError('');
    try { const [cats, farms] = await Promise.all([api.categories(), api.sellers()]); setCategories(cats); setSellers(farms); }
    catch { setCategories([]); setSellers([]); setCatalogError('분류·농가를 불러오지 못했습니다. 상품 검색은 계속 사용할 수 있습니다.'); }
    finally { taxonomyLoading.current = false; setTaxonomyBusy(false); }
  }, [api]);
  const applySearch = useCallback(async (value: string, chosen: ProductFilters) => {
    setProducts(undefined); setHasMore(false); setPage(1);
    const found = await api.products(value, 1, chosen); setProducts(found); setAppliedQuery(value); setAppliedFilters({ ...chosen }); setHasMore(found.length === 24);
  }, [api]);
  const search = useCallback(() => applySearch(query, filters), [applySearch, query, filters]);
  useEffect(() => { void loadTaxonomy(); void run(async () => {
    const found = await api.products(); setProducts(found); setHasMore(found.length === 24);
  }); }, [api, run, loadTaxonomy]);
  async function loadCart() {
    setQuote(undefined); invalidatePromotion();
    const items = await api.cart(); setCart(items);
    const savedAddresses = await api.addresses(); setAddresses(savedAddresses);
    setAddressId(current => savedAddresses.some(a => a.id === current) ? current : savedAddresses[0]?.id ?? '');
    const held = await api.activeReservation(); setReservation(held);
    if (held?.quote) {
      setQuote(held.quote);
      if (held.id !== reservation?.id) { resetSelection(); setPayable(held.quote.totalWon); }
      else if (!hasSelections) setPayable(held.quote.totalWon);
    }
    else { setPayable(undefined); if (items.length) setQuote(await api.quote()); }
    const pendingId = held?.pendingOrderId ?? order?.id;
    if (pendingId) {
      const current = await api.order(pendingId);
      if (current.status !== 'PENDING_PAYMENT') { setViewedOrder(current); setOrder(undefined); }
      else { setOrder(current); setPayable(current.payableWon); }
    }
    setCoupons([]); setCoupons(await api.coupons());
  }
  function invalidatePromotion() { setPayable(undefined); setAppliedPromotion(undefined); }
  function resetSelection() { setCoupon(''); setGoodsGrantId(''); setShippingChoices({}); invalidatePromotion(); }
  function selection(): OrderInput['selections'] {
    const goodsCoupon = goodsGrantId ? { grantId: goodsGrantId } : coupon.trim() ? { code: coupon.trim() } : undefined;
    const shippingCoupons = (quote?.shipments ?? []).flatMap(shipment => {
      const chosen = shippingChoices[shipment.key];
      return chosen ? [{ shipmentKey: shipment.key, ...chosen }] : [];
    });
    return { ...(goodsCoupon ? { goodsCoupon } : {}), ...(shippingCoupons.length ? { shippingCoupons } : {}) };
  }
  const hasSelections = Boolean(goodsGrantId || coupon.trim() || Object.values(shippingChoices).some(Boolean));
  function navigate(next: Screen) {
    setMessage('');
    if (!signedIn && !['home', 'event', 'products', 'product', 'login', 'signup', 'reset'].includes(next)) {
      setScreen('login'); setMessage('로그인 후 이용할 수 있습니다.'); return;
    }
    if (!['login', 'signup', 'reset'].includes(next)) setResumeProduct(false);
    setScreen(next);
    void run(async () => {
      if (next === 'products') await search();
      if (next === 'home') { setHome(undefined); void loadTaxonomy(); setHome(await api.home()); }
      if (next === 'cart') { setCart(undefined); await loadCart(); }
      if (next === 'orders') { setOrders(undefined); setOrderCursor(null); const result = await api.orders(); setOrders(result.items); setOrderCursor(result.nextCursor); }
      if (next === 'profile') {
        setAddresses(undefined); setPreferences(undefined); setRemovingAddressId(''); if (editingAddressId) resetAddressForm();
        await loadProfile();
      }
      if (next === 'questions') { setQuestions(undefined); setQuestionCursor(null); const result = await api.questions(); setQuestion(undefined); setQuestions(result.items); setQuestionCursor(result.nextCursor); }
      if (next === 'engagement') { setFavorites(undefined); setRestocks(undefined); await loadEngagement(); }
    });
  }
  // 누른 알림의 화면은 로그인 확인과 진행 중인 조회가 끝난 뒤에 연다.
  // 상품에서 로그인하러 왔으면 로그인한 뒤 보던 상품으로 돌아간다.
  useEffect(() => {
    if (!signedIn || busy) return;
    if (noticeScreen) { setNoticeScreen(undefined); navigate(noticeScreen); }
    else if (resumeProduct) { setResumeProduct(false); setScreen('product'); void run(loadProductEngagement); }
  });
  function askLogin() {
    setResumeProduct(true); setScreen('login');
    setMessage('로그인 후 이용할 수 있습니다. 로그인하면 보던 상품으로 돌아옵니다.');
  }
  async function chooseHome(target: HomeTarget) {
    if (target.type === 'home') { setHome(undefined); setHome(await api.home()); return; }
    if (target.type === 'product') { await openProduct(target.id); return; }
    if (target.type === 'event') { setHomeEvent(undefined); setScreen('event'); setHomeEvent(await api.homeEvent(target.id)); return; }
    const chosen: ProductFilters = target.type === 'category' ? { categoryId: target.id } : target.type === 'seller' ? { sellerId: target.id } : {};
    setQuery(''); setFilters(chosen); setScreen('products'); await applySearch('', chosen);
  }
  /** 두 개인 자료를 함께 읽는다. 실패한 쪽만 undefined(모름)로 남기고, 조회 중 로그인이 만료되면 지운 화면을 다시 채우지 않는다. */
  async function loadBoth<A, B>(first: Promise<A>, second: Promise<B>, apply: (first?: A, second?: B) => void) {
    const generation = authGeneration.current;
    const [one, two] = await Promise.allSettled([first, second]);
    if (generation !== authGeneration.current) throw new CustomerApiError('unauthorized');
    apply(one.status === 'fulfilled' ? one.value : undefined, two.status === 'fulfilled' ? two.value : undefined);
    const failed = [one, two].find(result => result.status === 'rejected');
    if (failed) throw failed.reason;
  }
  const loadEngagement = () => loadBoth(api.favorites(), api.restockSubscriptions(),
    (saved, waiting) => { setFavorites(saved); setRestocks(waiting); });
  const loadProfile = () => loadBoth(api.addresses(), api.preferences(),
    (list, saved) => { setAddresses(list); setPreferences(saved); });
  function resetAddressForm() { setAddress({ ...initialAddress }); setDefaultChoice(undefined); setEditingAddressId(''); }
  async function changeAddress(change: () => Promise<unknown>, done: string, onSaved: () => void) {
    let result = done;
    try { await change(); }
    catch (error) {
      if (!(error instanceof CustomerApiError && error.code === 'not_found')) throw error;
      result = '이미 삭제된 배송지입니다.';
    }
    onSaved();
    try { setAddresses(await api.addresses()); }
    catch (error) {
      if (error instanceof CustomerApiError && error.code === 'unauthorized') throw error;
      setAddresses(undefined); setMessage(`${result} 목록을 새로 불러오지 못했으니 배송지·알림을 다시 눌러 주세요.`); return;
    }
    setMessage(result);
  }
  async function saveAddress() {
    const problem = addressProblem(address);
    if (problem) { setMessage(problem); return; }
    const input = { ...address, isDefault: makeDefault };
    if (editingAddressId) await changeAddress(() => api.updateAddress(editingAddressId, input), '배송지를 수정했습니다.', resetAddressForm);
    else await changeAddress(() => api.addAddress(input), '배송지를 저장했습니다.', resetAddressForm);
  }
  async function changeEngagement(change: () => Promise<unknown>, done: string) {
    await change();
    try { await loadEngagement(); }
    catch (error) {
      if (error instanceof CustomerApiError && error.code === 'unauthorized') throw error;
      setMessage('변경은 저장됐지만 결과를 확인하지 못했습니다. 다시 확인해 주세요.'); return;
    }
    setMessage(done);
  }
  async function openProduct(id: string) {
    if (id !== product?.productId) setQuestionText('');
    setProduct(undefined); setProduct(await api.product(id)); setQuantity('1'); setScreen('product');
    if (signedIn) await loadProductEngagement();
  }
  async function loadProductEngagement() {
    try { await loadEngagement(); }
    catch (error) {
      // 상품은 공개 정보이므로 개인 상태를 확인하지 못해도 계속 보여 준다.
      if (error instanceof CustomerApiError && error.code === 'unauthorized') { setScreen('product'); throw error; }
    }
  }
  async function openOrder(id: string) {
    setViewedOrder(undefined); setRefundCases([]); setRefundsReady(false); setRefundShipmentId('');
    setRefundQuantities({}); setRefundReason(''); setRefundReasonCode('customer_request'); setRefundRetry(undefined);
    const found = await api.order(id); setViewedOrder(found); setLookupId(id);
    if (found.status === 'PAID') { setRefundCases(await api.refunds(id)); setRefundsReady(true); }
  }
  async function refreshRefunds() {
    if (!viewedOrder) return;
    setRefundsReady(false); setRefundCases([]);
    setRefundCases(await api.refunds(viewedOrder.id)); setRefundsReady(true);
  }
  // 첫 배송지는 기본으로 권하고, 그다음부터는 고객이 켤 때만 기본을 바꾼다.
  const makeDefault = defaultChoice ?? addresses?.length === 0;
  const addressForm = <>
    {addressFields.map(([field, label]) => <Field key={field} label={label} value={address[field]}
      onChange={value => setAddress(previous => ({ ...previous, [field]: value }))} />)}
    <View style={styles.row}><Text>기본 배송지로 설정</Text>
      <Switch accessibilityLabel="기본 배송지로 설정" value={makeDefault} disabled={busy} onValueChange={setDefaultChoice} /></View>
    <Button label={editingAddressId ? '수정 저장' : '배송지 저장'} disabled={busy} onPress={() => void run(saveAddress)} />
    {editingAddressId ? <Button label="수정 취소" disabled={busy} onPress={() => { setMessage(''); resetAddressForm(); }} /> : null}
  </>;
  const addressName = (item: Address) => (addresses ?? []).filter(other => other.label === item.label).length > 1
    ? `${item.label} ${item.line1}` : item.label;
  const engagementReady = favorites !== undefined && restocks !== undefined;
  const favorite = favorites?.some(item => item.productId === product?.productId) ?? false;
  const activeRestocks = restocks?.filter(item => item.productId === product?.productId && item.status === 'active') ?? [];
  const refundShipment = viewedOrder?.shipments.find(item => item.id === refundShipmentId);
  const preShipment = (shipment: Order['shipments'][number]) => shipment.status === 'PAID' &&
    ['READY', 'PACKING', 'DELAYED'].includes(shipment.fulfillment?.status ?? '');
  const refundPending = refundCases.some(item => item.shipmentOrderId === refundShipmentId &&
    !['REFUNDED', 'REJECTED'].includes(item.status));
  /** 이미 환불했거나 처리 중인 수량을 뺀, 지금 취소할 수 있는 수량. 최종 판단은 서버가 한다. */
  const cancellable = (line: Order['shipments'][number]['lines'][number]) => Math.max(0, line.quantity - refundCases
    .filter(item => item.shipmentOrderId === refundShipmentId && !['REQUESTED', 'REJECTED'].includes(item.status))
    .flatMap(item => item.lines).filter(item => item.optionId === line.optionId).reduce((sum, item) => sum + item.quantity, 0));
  const validRefundQuantities = Boolean(refundShipment) && refundShipment!.lines.every(line => {
    const value = Number(refundQuantities[line.optionId] ?? '0');
    return Number.isSafeInteger(value) && value >= 0 && value <= cancellable(line);
  });
  const refundLines = refundShipment?.lines.map(line => ({ optionId: line.optionId,
    quantity: Number(refundQuantities[line.optionId] ?? '0') })).filter(line => line.quantity > 0) ?? [];
  const canRefund = viewedOrder?.status === 'PAID' && refundsReady && refundShipment && preShipment(refundShipment) &&
    !refundPending && validRefundQuantities && refundLines.length > 0 && refundReason.trim().length > 0 && refundReason.trim().length <= 500;
  async function refreshCheckout() {
    if (!order) return;
    const current = await api.order(order.id);
    if (current.status !== 'PENDING_PAYMENT') { setViewedOrder(current); setOrder(undefined); }
    else setOrder(current);
    await loadCart();
  }
  const activeReservation = reservation?.status === 'ACTIVE';
  const bundle = (key: string) => `발송 묶음 ${(quote?.shipments.findIndex(item => item.key === key) ?? -1) + 1}`;
  const canOrder = activeReservation && Date.parse(reservation.expiresAt) > Date.now() &&
    Boolean(addressId) && payable !== undefined && !order && !reservation.pendingOrderId;

  return <SafeAreaView style={[styles.container, { paddingTop: StatusBar.currentHeight ?? 0 }]}>
    <StatusBar barStyle="dark-content" />
    <KeyboardAvoidingView behavior="padding" style={styles.frame}>
    <View style={styles.header}><Text style={styles.title}>어울몰</Text>
      <Text>개발판 · 실제 결제·발송 아님</Text></View>
    <View style={styles.menu}>{(['products', 'cart', 'orders', 'questions', 'profile', 'engagement'] as Screen[]).map((next, i) =>
      <Button key={next} label={['상품', '장바구니', '주문·배송', '내 문의', '배송지·알림', '찜·재입고'][i]}
        disabled={busy} onPress={() => navigate(next)} />)}
      <Button label="홈" disabled={busy} onPress={() => navigate('home')} />
      <Button label={signedIn ? '로그아웃' : '로그인'} disabled={busy}
        onPress={() => signedIn ? void run(async () => { await cancelKakao.current?.(); await pg.cancel(); authGeneration.current += 1; await api.logout(); clearPrivate(); }) : navigate('login')} />
    </View>
    {busy ? <ActivityIndicator accessibilityLabel="처리 중" /> : null}
    {message ? <Text accessibilityRole="alert" style={styles.message}>{message}</Text> : null}
    {pg.message ? <Text accessibilityRole="alert" style={styles.message}>{pg.message}</Text> : null}
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
      {screen === 'home' ? <CatalogHome content={home} categories={categories} sellers={sellers} busy={busy} imageOrigin={imageOrigin}
        choose={target => void run(() => chooseHome(target))} /> : null}
      {screen === 'event' ? <>
        {homeEvent ? 'status' in homeEvent ? <Text>{homeEvent.message}</Text> : <>
          <Text style={styles.heading}>{homeEvent.title}</Text><Text>{homeEvent.description}</Text>
          {homeEvent.products.map(item => <Button key={item.productId} label={`기획전 상품 ${item.title}`} disabled={busy}
            onPress={() => void run(() => openProduct(item.productId))} />)}
        </> : <Text>기획전 정보를 다시 확인해 주세요.</Text>}
        <Button label="전체 상품 둘러보기" disabled={busy} onPress={() => void run(() => chooseHome({ type: 'catalog' }))} />
      </> : null}
      {screen === 'products' ? <>
        <Text style={styles.heading}>상품 검색</Text><Field label="상품명·판매자 검색" value={query} onChange={setQuery} />
        <Text>상품 분류·농가·정렬을 선택한 뒤 검색을 누르세요.</Text>
        <Button label="전체 분류" disabled={busy} onPress={() => setFilters(previous => ({ ...previous, categoryId: undefined }))} />
        {categories.map(item => <Button key={item.id} label={`분류 ${item.parentId ? `${categories.find(parent => parent.id === item.parentId)?.name ?? ''} > ` : ''}${item.name}`}
          disabled={busy} onPress={() => setFilters(previous => ({ ...previous, categoryId: item.id }))} />)}
        <Button label="전체 농가" disabled={busy} onPress={() => setFilters(previous => ({ ...previous, sellerId: undefined }))} />
        {sellers.map(item => <Button key={item.id} label={`농가 ${item.displayName}`} disabled={busy}
          onPress={() => setFilters(previous => ({ ...previous, sellerId: item.id }))} />)}
        {(['latest', 'price_asc', 'price_desc'] as const).map((sort, i) => <Button key={sort} label={['최신순', '낮은 가격순', '높은 가격순'][i]}
          disabled={busy} onPress={() => setFilters(previous => ({ ...previous, sort }))} />)}
        <Text>선택 조건 분류 {filters.categoryId ? categories.find(item => item.id === filters.categoryId)?.name ?? '선택한 분류' : '전체'} · 농가 {filters.sellerId ? sellers.find(item => item.id === filters.sellerId)?.displayName ?? '선택한 농가' : '전체'} · 정렬 {sortNames[filters.sort ?? 'latest']}</Text>
        {catalogError ? <Text>{catalogError}</Text> : null}
        {taxonomyBusy ? <Text>분류·농가를 불러오는 중입니다. 상품 검색은 계속 사용할 수 있습니다.</Text> : null}
        <Button label="분류·농가 새로고침" disabled={taxonomyBusy} onPress={() => void loadTaxonomy()} />
        <Button label="검색" disabled={busy} onPress={() => void run(search)} />
        <Text>적용 조건 검색 {appliedQuery || '전체'} · 분류 {appliedFilters.categoryId ? categories.find(item => item.id === appliedFilters.categoryId)?.name ?? '선택한 분류' : '전체'} · 농가 {appliedFilters.sellerId ? sellers.find(item => item.id === appliedFilters.sellerId)?.displayName ?? '선택한 농가' : '전체'} · 정렬 {sortNames[appliedFilters.sort ?? 'latest']}</Text>
        {!busy && !products ? <Text>상품을 불러오지 못했습니다. 검색을 다시 눌러 주세요.</Text> : null}
        {products?.length === 0 ? <Text>판매 가능한 상품이 없습니다.</Text> : null}
        {products?.map(item => <View key={item.productId} style={styles.card}>
          <Text style={styles.heading}>{item.title}</Text><Text>{item.originLabel} · {item.sellerName}</Text>
          <Text>{won(item.minPriceWon)}부터</Text>
          <Button label={`${item.title} 상세`} disabled={busy} onPress={() => void run(() => openProduct(item.productId))} />
        </View>)}
        {hasMore ? <Button label="상품 더 보기" disabled={busy || page >= 1000} onPress={() => void run(async () => {
          const found = await api.products(appliedQuery, page + 1, appliedFilters); setProducts(previous => [...previous ?? [], ...found]);
          setPage(page + 1); setHasMore(found.length === 24);
        })} /> : null}
      </> : null}
      {screen === 'product' && product ? <>
        <Text style={styles.heading}>{product.title}</Text><Text>{product.originLabel} · {product.sellerName}</Text>
        <Text>{product.shippingMode === 'seller_direct' ? '판매자 직접 발송' : '어울몰 모아 발송'}</Text>
        {imageOrigin ? product.images?.map(image => <Image key={image.id} accessibilityLabel={`${product.title} 상품 사진`}
          style={styles.image} source={{ uri: `${imageOrigin}/catalog/products/${encodeURIComponent(product.productId)}/images/${encodeURIComponent(image.id)}` }} />) : null}
        <Text>{product.description}</Text><Field label="담을 수량" numeric value={quantity} onChange={setQuantity} />
        {product.saleStopped ? <Text style={styles.message}>판매가 중지된 상품입니다. 새로 구매할 수 없습니다.</Text> : null}
        {signedIn && !engagementReady ? busy ? <Text>찜·재입고 상태를 확인하는 중입니다.</Text> : <>
          <Text>찜·재입고 상태를 확인하지 못했습니다.</Text>
          <Button label="찜·재입고 상태 다시 확인" disabled={busy} onPress={() => void run(loadEngagement)} />
        </> : <Button label={favorite ? '찜 해제' : '찜 추가'} disabled={busy} onPress={() => {
          if (!signedIn) { askLogin(); return; }
          void run(() => favorite ? changeEngagement(() => api.removeFavorite(product.productId), '찜에서 제거했습니다.')
            : changeEngagement(() => api.addFavorite(product.productId), '찜에 저장했습니다.'));
        }} />}
        {activeRestocks.map(item => <View key={item.id} style={styles.card}>
          <Text>{`${item.optionName} 재입고 신청 중`}</Text>
          <Button label={`${item.optionName} 재입고 취소`} disabled={busy} onPress={() => void run(() =>
            changeEngagement(() => api.cancelRestock(item.id), '재입고 신청을 취소했습니다.'))} />
        </View>)}
        {product.options.map(option => <View key={option.id} style={styles.card}>
          <Text>{option.name} · {won(option.priceWon)} · {product.saleStopped ? '판매 중지' : `판매 가능 ${option.sellableQuantity}개`}</Text>
          <Button label={`${option.name} 담기`} disabled={busy || product.saleStopped || option.sellableQuantity < Number(quantity) ||
            !Number.isSafeInteger(Number(quantity)) || Number(quantity) < 1} onPress={() => {
            if (!signedIn) { askLogin(); return; }
            void run(async () => { await api.setCartItem(option.id, Number(quantity)); setMessage('장바구니에 저장했습니다.'); });
          }} />
          {option.sellableQuantity === 0 && !product.saleStopped && (!signedIn || engagementReady) &&
            !activeRestocks.some(item => item.optionName === option.name) ? <Button label={`${option.name} 재입고 신청`} disabled={busy}
            onPress={() => {
              if (!signedIn) { askLogin(); return; }
              void run(() => changeEngagement(() => api.subscribeRestock(product.productId, option.id),
                '재입고 신청을 저장했습니다. 신청 상태는 찜·재입고에서 확인하세요. 실제 알림 수신은 미확인입니다.'));
            }} /> : null}
        </View>)}
        <Field label="상품 문의" value={questionText} onChange={setQuestionText} />
        <Button label="문의 접수" disabled={busy || !questionText.trim()} onPress={() => {
          if (!signedIn) { askLogin(); return; }
          void run(async () => { await api.askQuestion(product.productId, questionText); setQuestionText(''); setMessage('문의가 접수되었습니다. 내 문의에서 답변을 확인하세요.'); });
        }} />
      </> : null}
      {screen === 'login' ? <>
        <Text style={styles.heading}>구매자 로그인</Text>
        <Field label="이메일" value={email} onChange={setEmail} /><Field label="비밀번호" value={password} onChange={setPassword} secret />
        <Button label="구매자 로그인" disabled={busy || !email.trim() || !password} onPress={() => void run(async () => {
          await cancelKakao.current?.();
          authGeneration.current += 1;
          try {
            await api.login(email, password); const actor = await api.me();
            if (actor.role !== 'customer') { clearPrivate(); throw new CustomerApiError('forbidden'); }
            setSignedIn(true); setScreen('products');
          } finally { setPassword(''); }
        })} />
        <Button label="가입하기" disabled={busy} onPress={() => navigate('signup')} />
        {kakaoMock?<KakaoMockLogin bridge={kakaoMock} authBusy={busy} onBegin={kakaoBegin} onSignedIn={kakaoSignedIn} onReady={kakaoReady}/>:null}
        <Button label="비밀번호 찾기" disabled={busy} onPress={() => navigate('reset')} />
        <Text>가입·비밀번호 복구의 실제 메일과 HTTPS 링크 확인은 인수테스트에 보류되어 있습니다.</Text>
      </> : null}
      {screen === 'signup' || screen === 'reset' ? <AccountRequest key={screen} api={api} kind={screen} busy={busy} run={run}
        back={() => navigate('login')} /> : null}
      {screen === 'cart' ? <>
        <Text style={styles.heading}>장바구니</Text>
        {!busy && !cart ? <Text>장바구니를 불러오지 못했습니다. 장바구니를 다시 눌러 주세요.</Text> : null}
        {cart?.length === 0 ? <Text>장바구니가 비어 있습니다.</Text> : cart?.map(item => <View key={item.optionId} style={styles.card}>
          <Text>{item.title} · {item.optionName} · {item.quantity}개</Text>
          <Text>{item.availability === 'available' && item.unitPriceWon !== null ? won(item.unitPriceWon) : '현재 구매 불가'}</Text>
          <Button label={`${item.optionName} 수량 늘리기`} disabled={busy || activeReservation} onPress={() => void run(async () => {
            await api.setCartItem(item.optionId, item.quantity + 1); await loadCart();
          })} />
          <Button label={`${item.optionName} 수량 줄이기`} disabled={busy || activeReservation || item.quantity <= 1} onPress={() => void run(async () => {
            await api.setCartItem(item.optionId, item.quantity - 1); await loadCart();
          })} />
          <Button label={`${item.optionName} 제거`} disabled={busy || activeReservation} onPress={() => void run(async () => {
            await api.removeCartItem(item.optionId); await loadCart();
          })} />
        </View>)}
        {quote ? <View style={styles.card}><Text>서버 견적 상품 {won(quote.goodsWon)} · 배송 {won(quote.shippingWon)}</Text>
          <Text style={styles.heading}>합계 {won(quote.totalWon)}</Text>
          {quote.shipments.map(shipment => <Text key={shipment.key}>{bundle(shipment.key)} · 상품 {won(shipment.goodsWon)} · 배송 {won(shipment.shippingWon)}</Text>)}
        </View> : null}
        <Button label="재고 예약" disabled={busy || pg.active || !quote || activeReservation} onPress={() => void run(async () => {
          const started = await api.reserve(); const held = await api.reservation(started.id);
          setReservation(held); setOrder(held.pendingOrderId ? await api.order(held.pendingOrderId) : undefined); resetSelection();
          if (held.status !== 'ACTIVE' || !held.quote) { setPayable(undefined); throw new CustomerApiError('conflict'); }
          setQuote(held.quote); setPayable(held.quote.totalWon);
        })} />
        {reservation ? <>
          <Text>{`${reservationStatusName(reservation.status)} · ${koreaTime(reservation.expiresAt)}까지`}</Text>
          <Button label="예약 해제" disabled={busy || !activeReservation || Boolean(order)} onPress={() => void run(async () => {
            setReservation(await api.release(reservation.id)); setPayable(undefined); await loadCart();
          })} />
          <Text style={styles.heading}>상품 할인 쿠폰</Text>
          <Text>보유 쿠폰과 입력 코드는 동시에 적용하지 않습니다. 혜택은 서버에서 다시 계산합니다.</Text>
          {coupons.filter(item => item.rule.kind === 'goods_discount').map(item => <View key={item.grantId}>
            <Button label={`상품 쿠폰 ${item.title}`} disabled={busy || !activeReservation || Boolean(order)}
              onPress={() => { setGoodsGrantId(item.grantId); setCoupon(''); invalidatePromotion(); }} />
            {goodsGrantId === item.grantId ? <Text>선택됨 · {item.title}</Text> : null}
          </View>)}
          <Field label="상품 할인 쿠폰 코드" value={coupon} disabled={busy || !activeReservation || Boolean(order)}
            onChange={value => { setCoupon(value); setGoodsGrantId(''); invalidatePromotion(); }} />
          <Button label="상품 쿠폰 사용 안 함" disabled={busy || !activeReservation || Boolean(order)}
            onPress={() => { setCoupon(''); setGoodsGrantId(''); invalidatePromotion(); }} />
          {quote?.shipments.map(shipment => <View key={shipment.key} style={styles.card}>
            <Text>{bundle(shipment.key)} 배송 지원</Text>
            {shipment.shippingWon === 0 ? <Text>무료배송 묶음에는 배송 지원을 적용하지 않습니다.</Text> : <>
              {coupons.filter(item => item.rule.kind === 'shipping_support').map(item => <View key={item.grantId}>
                <Button label={`${bundle(shipment.key)} 쿠폰 ${item.title}`} disabled={busy || !activeReservation || Boolean(order)}
                  onPress={() => { setShippingChoices(previous => ({ ...previous, [shipment.key]: { grantId: item.grantId } })); invalidatePromotion(); }} />
                {shippingChoices[shipment.key]?.grantId === item.grantId ? <Text>선택됨 · {item.title}</Text> : null}
              </View>)}
              <Field label={`${bundle(shipment.key)} 지원 코드`} value={shippingChoices[shipment.key]?.code ?? ''}
                disabled={busy || !activeReservation || Boolean(order)} onChange={value => {
                  setShippingChoices(previous => ({ ...previous, [shipment.key]: value.trim() ? { code: value.trim() } : undefined }));
                  invalidatePromotion();
                }} />
              <Button label={`${bundle(shipment.key)} 지원 사용 안 함`} disabled={busy || !activeReservation || Boolean(order)}
                onPress={() => { setShippingChoices(previous => ({ ...previous, [shipment.key]: undefined })); invalidatePromotion(); }} />
            </>}
          </View>)}
          <Button label="혜택 재견적" disabled={busy || !activeReservation || Boolean(order)} onPress={() => void run(async () => {
            invalidatePromotion();
            const result = await api.promotionQuote(reservation.id, selection()).catch(error => {
              const why = error instanceof CustomerApiError ? couponRefusal(error.status, error.detail, bundle) : undefined;
              throw why ? new CustomerApiError(error.code, why, error.status, error.detail) : error;
            });
            setAppliedPromotion(result); setPayable(result.payableTotalWon); setMessage(`할인 ${won(result.discountWon)} · 배송 지원 ${won(result.supportWon)}`);
          })} />
          {appliedPromotion ? <View style={styles.card}>
            {appliedPromotion.shipments.map(shipment => <Text key={shipment.key}>{bundle(shipment.key)} · 상품 할인 {won(shipment.discountWon)} ·
              배송 지원 {won(shipment.supportWon)} · 결제 소계 {won(shipment.payableTotalWon)}</Text>)}
            {appliedPromotion.message ? <Text>{appliedPromotion.message}</Text> : null}
            <Text>견적이며 주문·결제 완료가 아닙니다.</Text>
          </View> : null}
        </> : null}
        <Text style={styles.heading}>배송지 선택</Text>
        {!busy && !addresses ? <Text>배송지를 불러오지 못했습니다. 장바구니를 다시 눌러 주세요.</Text> : null}
        {addresses?.length === 0 ? <Text>배송지·알림 화면에서 배송지를 먼저 저장해 주세요.</Text> : addresses?.map(item =>
          <Button key={item.id} label={`${addressId === item.id ? '선택됨 · ' : ''}${item.label}${item.isDefault ? ' (기본)' : ''} ${item.line1}`} disabled={busy || Boolean(order)} onPress={() => setAddressId(item.id)} />)}
        {payable !== undefined ? <Text>서버 확인 결제금액 {won(payable)}</Text> : null}
        <Button label="주문 생성" disabled={busy || !canOrder} onPress={() => void run(async () => {
          const created = await api.submitOrder({ reservationId: reservation!.id, addressId,
            expectedPayableWon: payable!, selections: selection() });
          setOrder(created); setLookupId(created.id);
        })} />
        {order ? <>
          <Text>{`주문 ${orderNames[order.status] ?? order.status} · ${won(order.payableWon)}`}</Text>
          <Text>주문 번호 {order.id}</Text>
          <Text>모의 결제는 별도 격리·루프백 개발 서버에서만 가능합니다. 실제 PG 연동은 아닙니다.</Text>
          {enableMockPayment ? (['approve', 'decline', 'delay'] as const).map((outcome, i) =>
            <Button key={outcome} label={['모의 결제 승인', '모의 결제 거절', '모의 결제 지연'][i]} disabled={busy || pg.active || order.status !== 'PENDING_PAYMENT'}
              onPress={() => void run(async () => {
                const result = await api.payMock(order.id, outcome); setMessage(`모의 결제 ${paymentStatusName(result.status)} · 서버 주문 상태를 확인합니다.`);
                await refreshCheckout();
              })} />) : <Text>이 앱 실행에서는 모의 결제 버튼이 비활성입니다.</Text>}
          {pgMock ? <>
            <Text>PG 브라우저 모의 결제는 외부 브라우저에서 결과를 고른 뒤 앱으로 돌아옵니다. 실제 청구는 없습니다.</Text>
            <Button label="PG 브라우저 모의 결제" disabled={busy || pg.active || order.status !== 'PENDING_PAYMENT'} onPress={() => void pg.start(order.id)} />
          </> : null}
          <Button label="주문 상태 재조회" disabled={busy} onPress={() => void run(refreshCheckout)} />
        </> : null}
        {pg.waiting ? <><Text>브라우저에서 결제를 마치면 결과를 확인합니다.</Text>
          <Button label="PG 결제 취소" onPress={() => void pg.stop()} /></> : null}
        {pg.unconfirmed ? <Button label="서버 처리 재확인" disabled={busy || pg.active} onPress={() => void pg.recheck()} /> : null}
      </> : null}
      {screen === 'orders' ? <>
        <Text style={styles.heading}>본인 결제 완료 주문·배송</Text>
        {!busy && !orders ? <Text>주문을 불러오지 못했습니다. 주문·배송을 다시 눌러 주세요.</Text> : null}
        {orders?.length === 0 ? <Text>결제 완료 주문이 없습니다.</Text> : orders?.map(item => <Button key={item.id}
          label={orderLabel(item)} disabled={busy} onPress={() => void run(() => openOrder(item.id))} />)}
        {orderCursor ? <Button label="주문 더 보기" disabled={busy} onPress={() => void run(async () => {
          const result = await api.orders(orderCursor); setOrders(previous => [...previous ?? [], ...result.items]); setOrderCursor(result.nextCursor);
        })} /> : null}
        <Field label="본인 주문 번호" value={lookupId} onChange={setLookupId} />
        <Button label="주문·배송 조회" disabled={busy || !lookupId.trim()} onPress={() => void run(() => openOrder(lookupId.trim()))} />
        {viewedOrder ? <View style={styles.card}><Text>주문 {orderNames[viewedOrder.status] ?? viewedOrder.status} · {won(viewedOrder.payableWon)}</Text>
          <Text>주문 번호 {viewedOrder.id}</Text>
          {viewedOrder.shipments.map((shipment, index) => <View key={shipment.id} style={styles.card}>
            <Text>발송 묶음 {index + 1}</Text>
            {shipment.lines.map(line => <Text key={line.optionId}>{line.productName} {line.optionName} {line.quantity}개</Text>)}
            <Text>출고 상태 {shipment.fulfillment ? fulfillmentNames[shipment.fulfillment.status] ?? shipment.fulfillment.status :
              orderNames[shipment.status] ?? shipment.status}</Text>
            <Text>예상 출고일 {shipment.fulfillment?.expectedShipDate ?? '미등록'}</Text>
            <Text>{shipment.fulfillment?.carrier?.displayName ?? '택배사 미등록'} · {shipment.fulfillment?.trackingNumber ?? '운송장 미등록'}</Text>
            {shipment.fulfillment?.delayedReason ? <Text>{`지연 사유 ${shipment.fulfillment.delayedReason}`}</Text> : null}
            {shipment.fulfillment?.customerMessage ? <Text>{`고객 안내 ${shipment.fulfillment.customerMessage}`}</Text> : null}
            {viewedOrder.status === 'PAID' && preShipment(shipment) ? <Button label={`발송 묶음 ${index + 1} 취소·환불 선택`}
              disabled={busy || !refundsReady || Boolean(refundRetry)} onPress={() => {
                setRefundShipmentId(shipment.id); setRefundQuantities({}); setRefundReason(''); setRefundReasonCode('customer_request');
              }} /> : viewedOrder.status === 'PAID' ? <Text>출고 후에는 클레임 경로를 이용합니다. 출고 상태가 미확인인 경우 다시 조회해 주세요.</Text> : null}
          </View>)}
          {viewedOrder.status === 'PAID' ? <>
            <OrderSupport key={viewedOrder.id} api={api} order={viewedOrder} busy={busy} run={run} pickAttachment={pickAttachment} />
            <Text style={styles.heading}>출고 전 취소·환불 요청</Text>
            <Text>요청 접수는 환불 완료가 아닙니다. 출고 여부와 실제 결제금액은 서버·담당자가 확인합니다.</Text>
            <Button label="환불 내역 새로고침" disabled={busy} onPress={() => void run(refreshRefunds)} />
            {refundShipment ? <View style={styles.card}>
              {refundShipment.lines.map(line => <View key={line.optionId}>
                <Text>{line.productName} {line.optionName} 취소 가능 {cancellable(line)}개</Text>
                <Field label={`${line.productName} ${line.optionName} 취소 수량`} numeric
                value={refundQuantities[line.optionId] ?? '0'} disabled={busy || refundPending || Boolean(refundRetry)}
                onChange={value => setRefundQuantities(previous => ({ ...previous, [line.optionId]: value }))} /></View>)}
              <Text>0은 제외, 취소 가능 수량 이내의 정수만 접수합니다.</Text>
              {(['customer_request', 'other'] as const).map((code, i) => <Button key={code}
                label={['구매자 요청 사유', '기타 사유'][i]} disabled={busy || refundPending || Boolean(refundRetry)}
                onPress={() => setRefundReasonCode(code)} />)}
              <Text>선택 사유: {refundReasonCode === 'customer_request' ? '구매자 요청' : '기타'}</Text>
              <Field label="취소 상세 사유" value={refundReason} disabled={busy || refundPending || Boolean(refundRetry)} onChange={setRefundReason} />
              {refundRetry ? <Text>접수 결과가 불명확합니다. 입력을 유지한 채 같은 요청으로 재시도합니다.</Text> : null}
              {refundPending ? <Text>이 발송 주문의 기존 요청을 처리 중입니다.</Text> : null}
              <Button label="취소·환불 요청 접수" disabled={busy || !canRefund} onPress={() => void run(async () => {
                const input: RefundInput = refundRetry ?? { shipmentOrderId: refundShipment.id, lines: refundLines,
                  reasonCode: refundReasonCode, reason: refundReason.trim() };
                try {
                  const created = await api.requestRefund(viewedOrder.id, input);
                  setRefundCases(previous => [...previous.filter(item => item.id !== created.id), created]);
                  setRefundRetry(undefined); setRefundQuantities({}); setRefundReason('');
                  setMessage('요청 접수 · 환불 완료 아님. 처리 내역을 다시 확인하세요.');
                } catch (error) {
                  if (error instanceof CustomerApiError && error.code === 'offline') setRefundRetry(input);
                  throw error;
                }
              })} />
            </View> : null}
            {refundCases.map(item => <View key={item.id} style={styles.card}>
              <Text>환불 요청 {item.id} · {refundNames[item.status] ?? item.status}</Text><Text>{item.reason}</Text>
              <Text>{item.status === 'REJECTED' ? '반려되어 환불된 금액이 없습니다' : <>
                {item.status === 'REFUNDED' ? '환불 완료 · ' : item.amountFinal ? '확정 환불액 ' : '예상 환불액 '}
                {item.amountFinal || item.estimateAvailable ? won(item.totalRefundWon) : '서버 확인 중'}</>}</Text>
              {item.status === 'REJECTED' && item.decisionReason ? <Text>{`반려 사유 ${item.decisionReason}`}</Text> : null}
              {item.lines.map(line => <Text key={line.optionId}>{line.productName} {line.optionName} {line.quantity}개</Text>)}
              {item.history.map((event, i) => <Text key={i}>{refundNames[event.toStatus] ?? event.toStatus} · {koreaTime(event.createdAt)}</Text>)}
            </View>)}
          </> : null}
        </View> : null}
      </> : null}
      {screen === 'engagement' ? <>
        <Text style={styles.heading}>내 찜 상품</Text>
        {!busy && !favorites ? <Text>찜한 상품을 불러오지 못했습니다. 찜·재입고를 다시 눌러 주세요.</Text> : null}
        {!busy && favorites?.length === 0 ? <Text>찜한 상품이 없습니다.</Text> : null}
        {favorites?.map(item => <View key={item.productId} style={styles.card}>
          <Text>{item.title ?? '현재 비공개 상품'}</Text>
          {!item.published ? <Text>비공개 상품</Text> : item.saleStopped ? <Text>판매 중지 상품</Text> : null}
          <Button label={`${item.title ?? '현재 비공개 상품'} 상세`} disabled={busy || !item.published}
            onPress={() => void run(() => openProduct(item.productId))} />
          <Button label={`${item.title ?? '현재 비공개 상품'} 찜 제거`} disabled={busy}
            onPress={() => void run(() => changeEngagement(() => api.removeFavorite(item.productId), '찜에서 제거했습니다.'))} />
        </View>)}
        <Text style={styles.heading}>내 재입고 신청</Text>
        <Text>신청 상태를 서버에서 조회합니다. 실제 푸시·메일 수신 시험은 아닙니다.</Text>
        {!busy && !restocks ? <Text>재입고 신청을 불러오지 못했습니다. 찜·재입고를 다시 눌러 주세요.</Text> : null}
        {!busy && restocks?.length === 0 ? <Text>재입고 신청이 없습니다.</Text> : null}
        {restocks?.map(item => <View key={item.id} style={styles.card}>
          <Text>{item.title ?? '현재 비공개 상품'} · {item.optionName}</Text>
          <Text>{{ active: '신청 중', cancelled: '신청 취소됨', notified: '알림 처리됨 · 실제 수신 미확인' }[item.status]}</Text>
          <Text>{{ unpublished: '비공개 상품', sale_stopped: '판매 중지', missing: '현재 옵션 없음',
            available: '현재 구매 가능', sold_out: '현재 품절' }[item.optionState]}</Text>
          {item.optionState !== 'unpublished' ? <Button label={`${item.title ?? '현재 비공개 상품'} ${item.optionName} 상품 보기`} disabled={busy}
            onPress={() => void run(() => openProduct(item.productId))} /> : null}
          {item.status === 'active' ? <Button label={`${item.title ?? '현재 비공개 상품'} ${item.optionName} 재입고 취소`} disabled={busy}
            onPress={() => void run(() => changeEngagement(() => api.cancelRestock(item.id), '재입고 신청을 취소했습니다.'))} /> : null}
        </View>)}
      </> : null}
      {screen === 'profile' ? <>
        <Text style={styles.heading}>배송지</Text>
        {!busy && !addresses ? <Text>배송지를 불러오지 못했습니다. 배송지·알림을 다시 눌러 주세요.</Text> : null}
        {addresses?.length === 0 ? <Text>저장된 배송지가 없습니다.</Text> : null}
        {addresses?.map(item => <View key={item.id} style={styles.card}>
          <Text style={styles.heading}>{`${item.label}${item.isDefault ? ' · 기본' : ''}`}</Text>
          <Text>{`${item.recipientName} · ${maskedPhone(item.phone)}`}</Text>
          <Text>{`${item.postalCode} ${item.line1} ${item.line2}`.trim()}</Text>
          {editingAddressId === item.id ? addressForm : removingAddressId === item.id ? <>
            <Text>이 배송지를 삭제할까요? 이미 주문한 상품의 배송지는 바뀌지 않습니다.</Text>
            <Button label={`${addressName(item)} 삭제 확인`} disabled={busy} onPress={() => void run(() => changeAddress(
              () => api.removeAddress(item.id), '배송지를 삭제했습니다.', () => setRemovingAddressId('')))} />
            <Button label={`${addressName(item)} 삭제 취소`} disabled={busy} onPress={() => setRemovingAddressId('')} />
          </> : <>
            <Button label={`${addressName(item)} 수정`} disabled={busy} onPress={() => {
              const { label, recipientName, phone, postalCode, line1, line2, isDefault } = item;
              setMessage(''); setRemovingAddressId(''); setEditingAddressId(item.id); setDefaultChoice(isDefault);
              setAddress({ label, recipientName, phone, postalCode, line1, line2 });
            }} />
            <Button label={`${addressName(item)} 삭제`} disabled={busy} onPress={() => {
              setMessage(''); if (editingAddressId) resetAddressForm(); setRemovingAddressId(item.id); }} />
          </>}
        </View>)}
        {editingAddressId ? null : <><Text style={styles.heading}>새 배송지</Text>{addressForm}</>}
        <DeletionRequest api={api} busy={busy} run={run} />
        <Text style={styles.heading}>수신 동의 설정</Text>
        {preferences ? (['marketingEmail', 'marketingSms', 'push'] as const).map((field, i) => <View key={field} style={styles.row}>
          <Text>{['이메일 수신 동의', '문자 수신 동의', '푸시 수신 동의'][i]}</Text><Switch accessibilityLabel={['이메일 수신 동의', '문자 수신 동의', '푸시 수신 동의'][i]}
            value={preferences[field]} disabled={busy} onValueChange={value => setPreferences({ ...preferences, [field]: value })} />
        </View>) : busy ? null : <><Text>수신 설정을 불러오지 못했습니다. 저장된 동의는 그대로입니다.</Text>
          <Button label="수신 설정 다시 불러오기" disabled={busy} onPress={() => void run(async () => setPreferences(await api.preferences()))} /></>}
        {preferences ? <Button label="수신 설정 저장" disabled={busy} onPress={() => void run(async () => {
          await api.savePreferences(preferences); setMessage('서버 수신 설정을 저장했습니다. 실제 발송 시험은 아닙니다.');
        })} /> : null}
        {notifications ? <DeviceNotificationPanel notifications={notifications} enableMock={enableMockNotifications} /> :
          <Text>기기 푸시 권한·실제 수신은 미확인입니다. 주문·내 문의에서 결과를 직접 확인하세요.</Text>}
        {push ? <PushDevicePanel api={api} push={push} /> : null}
      </> : null}
      {screen === 'questions' ? <>
        <Text style={styles.heading}>내 상품 문의</Text>
        {!busy && !questions ? <Text>문의를 불러오지 못했습니다. 내 문의를 다시 눌러 주세요.</Text> : null}
        {questions?.length === 0 ? <Text>접수한 문의가 없습니다.</Text> : questions?.map(item => <Button key={item.id}
          label={`${questionStatusName(item.status)} · ${item.body}`} disabled={busy} onPress={() => void run(async () => setQuestion(await api.question(item.id)))} />)}
        {questionCursor ? <Button label="문의 더 보기" disabled={busy} onPress={() => void run(async () => {
          const result = await api.questions(questionCursor); setQuestions(previous => [...previous ?? [], ...result.items]); setQuestionCursor(result.nextCursor);
        })} /> : null}
        {question ? <View style={styles.card}><Text>{question.body}</Text><Text>{questionStatusName(question.status)}</Text>
          {question.messages?.map(item => <Text key={item.id}>{authorName(item.authorRole)} · {item.body}</Text>)}
        </View> : null}
      </> : null}
    </ScrollView>
    </KeyboardAvoidingView>
  </SafeAreaView>;
}
const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#faf7ef' }, frame: { flex: 1 }, header: { padding: 16 }, title: { fontSize: 26, color: '#302a20' },
  heading: { fontSize: 18, fontWeight: '600', marginVertical: 8 }, content: { padding: 16, paddingBottom: 40 },
  menu: { flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: 8 }, button: { padding: 12, margin: 4, borderRadius: 8, backgroundColor: '#5b481f', minHeight: 44 },
  buttonText: { color: '#fff', fontSize: 16 }, disabled: { opacity: 0.5 }, field: { marginVertical: 8 },
  input: { borderWidth: 1, borderColor: '#716850', backgroundColor: '#fff', padding: 12, fontSize: 16, borderRadius: 6 },
  card: { padding: 12, marginVertical: 8, backgroundColor: '#fff', borderRadius: 8 }, message: { padding: 12, color: '#8b1d16' },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 8 }, image: { width: '100%', height: 220, resizeMode: 'contain' },
});
