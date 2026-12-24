import { useCallback, useEffect, useRef, useState } from 'react';
import { CustomerApiError, type Order } from './customer-api';
import type { PgMockBridge } from './pg-mock-bridge';
import { isPgMockReturn, PgMockNotice, pgMockText, type PgMockResult } from './pg-mock-core';

/** 앱 최상단에서 쓴다. 결제창에서 돌아올 때 고객이 어느 화면에 있어도 결과를 받는다. */
export function usePgMock(bridge: PgMockBridge | undefined, onOrder: (order: Order) => void) {
  const [phase, setPhase] = useState<'idle' | 'working' | 'waiting'>('idle');
  const [message, setMessage] = useState('');
  const [unconfirmed, setUnconfirmed] = useState<{ orderId: string; attemptId: string }>();
  const latest = useRef(onOrder); latest.current = onOrder;
  const current = useRef<{ phase: typeof phase; orderId: string }>({ phase: 'idle', orderId: '' });
  const move = useCallback((next: typeof phase) => { current.current.phase = next; setPhase(next); }, []);
  const show = useCallback((result: PgMockResult | undefined) => {
    if (!result) return;
    setMessage(pgMockText(result.kind));
    setUnconfirmed(result.kind === 'unconfirmed' && result.attemptId ? { orderId: current.current.orderId, attemptId: result.attemptId } : undefined);
    if (result.order) latest.current(result.order);
  }, []);
  const problem = (error: unknown) => setMessage(error instanceof PgMockNotice || error instanceof CustomerApiError ? error.message : pgMockText('unconfirmed'));

  useEffect(() => bridge?.subscribe(url => {
    if (!isPgMockReturn(url)) return;
    // 앱이 다시 켜지면 증명이 없으므로 결과를 짐작하지 않고 확인할 곳만 알린다
    if (current.current.phase === 'idle') {
      setMessage(previous => previous || '이전 결제를 이어받을 수 없습니다. 주문·배송 또는 장바구니에서 결제 상태를 확인해 주세요'); return;
    }
    if (current.current.phase !== 'waiting') return;
    move('working');
    bridge.flow.accept(url).then(result => { if (result) { show(result); move('idle'); } }, error => { problem(error); move('waiting'); });
  }), [bridge, move, show]);
  useEffect(() => {
    if (phase !== 'waiting') return;
    const timer = setTimeout(() => { bridge?.flow.invalidate(); move('idle'); setMessage('결제창 시간이 지났습니다. 주문 상태를 재조회한 뒤 다시 시작해 주세요'); }, 300_000);
    return () => clearTimeout(timer);
  }, [bridge, phase, move]);

  const invalidate = useCallback(() => { bridge?.flow.invalidate(); move('idle'); setMessage(''); setUnconfirmed(undefined); }, [bridge, move]);
  return {
    active: phase !== 'idle', waiting: phase === 'waiting', message, unconfirmed, invalidate,
    /** 로그아웃 전에도 쓴다. 취소를 확인하지 못하면 오류를 돌려준다. */
    async cancel() { if (!bridge || current.current.phase === 'idle') return; await bridge.flow.cancel(); move('idle'); },
    async start(orderId: string) {
      if (!bridge || current.current.phase !== 'idle') return;
      current.current.orderId = orderId; setMessage(''); setUnconfirmed(undefined); move('working');
      try { const result = await bridge.flow.start(orderId); if (result.kind === 'waiting') move('waiting'); else { show(result); move('idle'); } }
      catch (error) { problem(error); move('idle'); }
    },
    async stop() {
      if (!bridge || current.current.phase !== 'waiting') return;
      move('working');
      try { await bridge.flow.cancel(); setMessage(pgMockText('cancelled')); move('idle'); }
      catch { setMessage('결제 취소를 확인하지 못했습니다. 취소를 다시 눌러 주세요'); move('waiting'); }
    },
    async recheck() {
      if (!bridge || !unconfirmed || current.current.phase !== 'idle') return;
      current.current.orderId = unconfirmed.orderId; move('working');
      try { show(await bridge.flow.reconcile(unconfirmed.orderId, unconfirmed.attemptId)); } catch (error) { problem(error); } finally { move('idle'); }
    },
  };
}
