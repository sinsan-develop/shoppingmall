import { useRef, useState, type FormEvent } from 'react';
import { newHomeId } from '../admin/home/ids';

export type Address = {
  id: string; label: string; recipientName: string; phone: string;
  postalCode: string; line1: string; line2: string; isDefault: boolean;
};
type Attempt = { body: string; requestId: string };

/** 응답을 못 받고 같은 내용을 다시 저장하면 같은 요청 번호를 써서 서버가 한 건으로 처리하게 한다. */
export function addressAttempt(previous: Attempt | undefined, body: string,
  createId: () => string = () => newHomeId()): Attempt {
  return previous?.body === body ? previous : { body, requestId: createId() };
}

export function addressFailure(status: number): string {
  if (status === 401 || status === 403) return '로그인이 끝났습니다. 다시 로그인한 뒤 진행해 주세요';
  if (status === 404) return '이미 삭제된 배송지입니다';
  if (status === 400) return '배송지를 저장하지 못했습니다. 입력값을 확인해 주세요';
  return '요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요';
}

export function maskedPhone(value: string) {
  const digits = value.replace(/\D/g, '');
  return digits.length >= 4 ? `***-***-${digits.slice(-4)}` : '***';
}

export function AddressPanel({ apiOrigin, initialAddresses }: {
  apiOrigin: string; initialAddresses: Address[];
}) {
  const [addresses, setAddresses] = useState(initialAddresses);
  const [editing, setEditing] = useState<Address>();
  const [removingId, setRemovingId] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const attempt = useRef<Attempt>(undefined);
  const url = `${apiOrigin}/customer/addresses`;

  async function change(request: () => Promise<Response>, done: string, onSaved: () => void) {
    if (busy) return;
    setBusy(true); setMessage('');
    try {
      const response = await request();
      if (response.ok) onSaved();
      else {
        setMessage(addressFailure(response.status));
        if (response.status === 409) attempt.current = undefined;
        if (response.status !== 404) return;
        setEditing(undefined); setRemovingId('');
      }
      const refreshed = await fetch(url, { credentials: 'include', cache: 'no-store' }).catch(() => undefined);
      if (!refreshed?.ok) {
        setMessage(`${response.ok ? done : addressFailure(response.status)}. 목록을 새로고침하지 못했으니 화면을 다시 열어 주세요`);
        return;
      }
      setAddresses(await refreshed.json() as Address[]);
      if (response.ok) setMessage(done);
    } catch {
      setMessage('서버에 연결할 수 없습니다. 같은 내용으로 다시 시도해 주세요');
    } finally { setBusy(false); }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const text = (name: string) => String(fields.get(name) ?? '');
    const body = JSON.stringify({ label: text('label'), recipientName: text('recipientName'),
      phone: text('phone'), postalCode: text('postalCode'), line1: text('line1'), line2: text('line2'),
      isDefault: fields.get('isDefault') === 'on' });
    const headers = { 'content-type': 'application/json' };
    if (editing) {
      void change(() => fetch(`${url}/${encodeURIComponent(editing.id)}`,
        { method: 'PUT', credentials: 'include', headers, body }), '배송지를 수정했습니다', () => setEditing(undefined));
      return;
    }
    const current = addressAttempt(attempt.current, body);
    attempt.current = current;
    void change(() => fetch(url, { method: 'POST', credentials: 'include',
      headers: { ...headers, 'idempotency-key': current.requestId }, body }), '배송지를 저장했습니다',
    () => { attempt.current = undefined; form.reset(); });
  }

  function remove(item: Address) {
    void change(() => fetch(`${url}/${encodeURIComponent(item.id)}`, { method: 'DELETE', credentials: 'include' }),
      '배송지를 삭제했습니다', () => {
        setRemovingId('');
        if (editing?.id === item.id) setEditing(undefined);
      });
  }

  const notice = message ? <p role="status" className="profile-message">{message}</p> : null;

  return <section className="account-card profile-card" aria-labelledby="address-title">
    <h2 id="address-title">배송지</h2>
    {addresses.length === 0 ? <p>저장된 배송지가 없습니다</p> : (
      <ul className="address-list">{addresses.map((item) => (
        <li key={item.id}><strong>{item.label}{item.isDefault ? ' · 기본' : ''}</strong><br />
          {item.recipientName} · {maskedPhone(item.phone)}<br />{item.postalCode} {item.line1} {item.line2}
          {removingId === item.id ? <div role="group" aria-label={`${item.label} 삭제 확인`}>
            <p>이 배송지를 삭제할까요? 이미 주문한 상품의 배송지는 바뀌지 않습니다</p>
            <button type="button" className="primary-button" disabled={busy} onClick={() => remove(item)}>삭제 확인</button>{' '}
            <button type="button" className="secondary-button" disabled={busy} autoFocus
              onClick={() => { setMessage(''); setRemovingId(''); }}>취소</button>
            {notice}
          </div> : <div>
            <button type="button" className="secondary-button" disabled={busy} aria-label={`${item.label} 수정`}
              onClick={() => { setMessage(''); setRemovingId(''); setEditing(item); }}>수정</button>{' '}
            <button type="button" className="secondary-button" disabled={busy} aria-label={`${item.label} 삭제`}
              onClick={() => { setMessage(''); setRemovingId(item.id); }}>삭제</button>
          </div>}
        </li>
      ))}</ul>
    )}
    <form key={editing?.id ?? 'new'} className="account-form" onSubmit={save}
      aria-label={editing ? `${editing.label} 배송지 수정` : '새 배송지 입력'}>
      {editing ? <strong>{editing.label} 배송지 수정</strong> : null}
      <label htmlFor="address-label">배송지 이름</label><input id="address-label" name="label" required maxLength={40}
        defaultValue={editing?.label} autoFocus={Boolean(editing)} />
      <label htmlFor="recipient-name">받는 분</label><input id="recipient-name" name="recipientName" required maxLength={80}
        defaultValue={editing?.recipientName} />
      <label htmlFor="recipient-phone">연락처</label><input id="recipient-phone" name="phone" type="tel" required maxLength={20}
        defaultValue={editing?.phone} />
      <label htmlFor="postal-code">우편번호</label><input id="postal-code" name="postalCode" inputMode="numeric"
        pattern="[0-9]{5}" required defaultValue={editing?.postalCode} />
      <label htmlFor="address-line1">기본 주소</label><input id="address-line1" name="line1" required maxLength={200}
        defaultValue={editing?.line1} />
      <label htmlFor="address-line2">상세 주소</label><input id="address-line2" name="line2" maxLength={200}
        defaultValue={editing?.line2} />
      <label className="check-row"><input name="isDefault" type="checkbox" defaultChecked={editing?.isDefault} /> 기본 배송지로 설정</label>
      <button className="primary-button" type="submit" disabled={busy}>{editing ? '수정 저장' : '배송지 저장'}</button>
      {editing ? <button className="secondary-button" type="button" disabled={busy}
        onClick={() => { setMessage(''); setEditing(undefined); }}>수정 취소</button> : null}
    </form>
    {removingId ? null : notice}
  </section>;
}
