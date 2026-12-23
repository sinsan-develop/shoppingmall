import { useEffect, useState } from 'react';
import { DeletionRequestControls } from './deletion-request-controls';

type Request = { status: string; requestedAt: string };

export function deletionFailure(status: number): string {
  return status === 401 || status === 403 ? '로그인이 끝났습니다. 다시 로그인한 뒤 진행해 주세요'
    : '탈퇴 요청을 접수하지 못했습니다. 잠시 후 다시 시도해 주세요';
}

export function DeletionRequestStatus({ request }: { request: Request }) {
  return <p role="status"><strong>탈퇴 요청이 접수되어 있습니다</strong><br />
    접수일 {new Date(request.requestedAt).toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul' })} · 계정은 아직 삭제되지 않았습니다</p>;
}

export function DeletionRequestPanel({ apiOrigin }: { apiOrigin: string }) {
  const [request, setRequest] = useState<Request | null>(null);
  const [checking, setChecking] = useState(true);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const url = `${apiOrigin}/customer/deletion-request`;

  async function load(signal?: AbortSignal) {
    const response = await fetch(url, { credentials: 'include', cache: 'no-store', signal });
    if (!response.ok) throw new Error('Deletion request unavailable');
    setRequest((await response.json() as { request: Request | null }).request);
  }

  useEffect(() => {
    const controller = new AbortController();
    // 상태를 못 읽어도 접수는 할 수 있다. 이미 접수했다면 서버가 중복을 막는다.
    load(controller.signal).catch(() => undefined)
      .finally(() => { if (!controller.signal.aborted) setChecking(false); });
    return () => controller.abort();
  }, [url]);

  async function submit() {
    if (busy || !confirming) return;
    setBusy(true); setMessage('');
    try {
      const response = await fetch(url, { method: 'POST', credentials: 'include' });
      if (!response.ok && response.status !== 409) { setMessage(deletionFailure(response.status)); return; }
      setConfirming(false);
      await load().catch(() => setMessage(response.ok ? '탈퇴 요청이 접수되었습니다. 계정은 아직 삭제되지 않았습니다'
        : '이미 접수된 탈퇴 요청이 있습니다'));
    } catch {
      setMessage('서버에 연결할 수 없습니다. 다시 시도해 주세요');
    } finally { setBusy(false); }
  }

  return <section className="account-card profile-card" aria-labelledby="deletion-title">
    <h2 id="deletion-title">탈퇴 요청</h2>
    <p>요청을 접수해 운영자가 검토합니다. 이 단계에서 계정이 즉시 삭제되지는 않습니다</p>
    {checking ? <p role="status">접수 상태를 확인하는 중입니다</p>
      : request ? <DeletionRequestStatus request={request} />
        : <DeletionRequestControls confirming={confirming} busy={busy}
          onBegin={() => { setMessage(''); setConfirming(true); }}
          onCancel={() => { setMessage(''); setConfirming(false); }} onConfirm={() => void submit()} />}
    {message ? <p role="status" className="profile-message">{message}</p> : null}
  </section>;
}
