'use client';

import { useEffect, useState } from 'react';

const apiOrigin = process.env.NEXT_PUBLIC_API_ORIGIN ??
  (process.env.NODE_ENV === 'production' ? undefined : 'http://127.0.0.1:9092');

/** 로그인 상태를 모르거나 확인하지 못하면 로그인 링크를 보인다. */
export function HomeAccountLinks() {
  const [role, setRole] = useState('');
  useEffect(() => {
    if (!apiOrigin) return;
    const controller = new AbortController();
    fetch(`${apiOrigin}/auth/me`, { credentials: 'include', cache: 'no-store', signal: controller.signal })
      .then(async (response) => {
        const session = response.ok ? await response.json() as { role: string } : undefined;
        if (session && !controller.signal.aborted) setRole(session.role);
      }).catch(() => {});
    return () => controller.abort();
  }, []);
  if (!role) return <a className="text-link" href="/login">로그인</a>;
  return <>
    <a className="text-link" href="/account">내 계정</a>
    {role === 'customer' ? <a className="text-link" href="/cart">장바구니</a> : null}
  </>;
}
