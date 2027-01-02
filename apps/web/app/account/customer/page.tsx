'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { AddressPanel, type Address } from './address-panel';
import { DeletionRequestPanel } from './deletion-request-panel';
import { EngagementLists } from './engagement-lists';
import { CustomerClaimsPanel } from './customer-claims';
import { CustomerOrderPanel } from './order-panel';
import { CustomerQuestionPanel } from './question-panel';

type Preferences = { marketingEmail: boolean; marketingSms: boolean; push: boolean };

const apiOrigin = process.env.NEXT_PUBLIC_API_ORIGIN ??
  (process.env.NODE_ENV === 'production' ? undefined : 'http://127.0.0.1:9092');

export default function CustomerProfilePage() {
  const [state, setState] = useState<'loading' | 'ready' | 'unauthorized' | 'unavailable'>('loading');
  const [addresses, setAddresses] = useState<Address[]>([]);
  const [preferences, setPreferences] = useState<Preferences>({ marketingEmail: false, marketingSms: false, push: false });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [claimRefresh, setClaimRefresh] = useState(0);

  useEffect(() => {
    if (!apiOrigin) { setState('unavailable'); return; }
    const controller = new AbortController();
    const options = { credentials: 'include' as const, signal: controller.signal };
    async function load() {
      const me = await fetch(`${apiOrigin}/auth/me`, options);
      if (!me.ok) { setState(me.status === 401 ? 'unauthorized' : 'unavailable'); return; }
      const actor = await me.json() as { role: string };
      if (actor.role !== 'customer') { setState('unauthorized'); return; }
      const [addressResponse, preferenceResponse] = await Promise.all([
        fetch(`${apiOrigin}/customer/addresses`, options),
        fetch(`${apiOrigin}/customer/preferences`, options),
      ]);
      if (!addressResponse.ok || !preferenceResponse.ok) { setState('unavailable'); return; }
      setAddresses(await addressResponse.json() as Address[]);
      setPreferences(await preferenceResponse.json() as Preferences);
      setState('ready');
    }
    load().catch((error: unknown) => {
      if (error instanceof Error && error.name !== 'AbortError') setState('unavailable');
    });
    return () => controller.abort();
  }, []);

  async function savePreferences(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!apiOrigin || busy) return;
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch(`${apiOrigin}/customer/preferences`, {
        method: 'PUT', credentials: 'include', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(preferences),
      });
      setMessage(response.ok ? '수신 설정을 저장했습니다' : '수신 설정을 저장하지 못했습니다');
    } catch {
      setMessage('서버에 연결할 수 없습니다');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main id="main-content" tabIndex={-1} className="shell account-shell">
      <a className="text-link" href="/account">내 계정으로</a>
      <h1>내 쇼핑과 배송 설정</h1>
      {state === 'loading' ? <p role="status">고객 정보 확인 중</p> : null}
      {state === 'unauthorized' ? <p role="alert">구매자 로그인 후 이용할 수 있습니다. 다른 역할이면 로그아웃한 뒤 구매자로 다시 로그인해 주세요</p> : null}
      {state === 'unavailable' ? <p role="alert">고객 정보를 불러올 수 없습니다</p> : null}
      {state === 'ready' ? (
        <div className="profile-grid">
          <EngagementLists />
          <CustomerClaimsPanel refresh={claimRefresh} />
          {apiOrigin ? <AddressPanel apiOrigin={apiOrigin} initialAddresses={addresses} /> : null}
          {apiOrigin ? <CustomerOrderPanel apiOrigin={apiOrigin}
            onClaimCreated={() => setClaimRefresh((value) => value + 1)} /> : null}
          {apiOrigin ? <CustomerQuestionPanel apiOrigin={apiOrigin} /> : null}
          <div>
            <section className="account-card profile-card" aria-labelledby="consent-title">
              <h2 id="consent-title">알림 수신 설정</h2>
              <p>마케팅 알림은 기본적으로 수신하지 않습니다</p>
              <form className="account-form" onSubmit={savePreferences}>
                <label className="check-row"><input type="checkbox" checked={preferences.marketingEmail} onChange={(event) => setPreferences({ ...preferences, marketingEmail: event.target.checked })} /> 이메일 마케팅</label>
                <label className="check-row"><input type="checkbox" checked={preferences.marketingSms} onChange={(event) => setPreferences({ ...preferences, marketingSms: event.target.checked })} /> 문자 마케팅</label>
                <label className="check-row"><input type="checkbox" checked={preferences.push} onChange={(event) => setPreferences({ ...preferences, push: event.target.checked })} /> 앱 푸시</label>
                <button className="primary-button" type="submit" disabled={busy}>수신 설정 저장</button>
              </form>
              {message ? <p role="status" className="profile-message">{message}</p> : null}
            </section>
            {apiOrigin ? <DeletionRequestPanel apiOrigin={apiOrigin} /> : null}
          </div>
        </div>
      ) : null}
    </main>
  );
}
