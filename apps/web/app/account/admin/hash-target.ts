import { useEffect } from 'react';

/** 목록을 나중에 불러오면 브라우저가 주소의 #항목으로 이동하지 못하므로 직접 이동한다. */
export function showHashTarget(hash: string, root: Pick<Document, 'getElementById'>): boolean {
  const target = hash.length > 1 ? root.getElementById(hash.slice(1)) : null;
  if (!target) return false;
  target.tabIndex = -1;
  target.scrollIntoView({ block: 'start' });
  target.focus({ preventScroll: true });
  return true;
}

export function useHashTarget(ready: boolean) {
  useEffect(() => { if (ready) showHashTarget(window.location.hash, document); }, [ready]);
}
