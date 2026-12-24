import { useState } from 'react';
import { Image, Pressable, Text, View } from 'react-native';
import { photoSizeMessage, photoTypeMessage } from './attachment-picker-core';
import { scanStatusName } from './korean';
import { CustomerApi, CustomerApiError, type Attachment, type PickAttachment } from './customer-api';

// 어떤 이유로 거절됐는지 고객이 알 수 있게 바꾼다. 결과를 모르는 오류는 그대로 둔다.
function uploadFailure(error: unknown) {
  if (!(error instanceof CustomerApiError)) return error;
  if (error.code === 'invalid') return new CustomerApiError('invalid', '사진 파일을 읽을 수 없습니다. 다른 사진을 선택해 주세요.');
  if (error.code === 'conflict') return new CustomerApiError('conflict', '첨부 상태가 달라져 사진을 올리지 못했습니다. 첨부 새로고침으로 확인해 주세요.');
  return error;
}

export default function AttachmentPanel({ api, kind, targetId, items, pickAttachment, busy, run, reload, closed = false }: {
  api: CustomerApi; kind: 'review' | 'claim'; targetId: string; items: { id: string; scanStatus?: string }[];
  pickAttachment?: PickAttachment; busy: boolean; run: (task: () => Promise<void>) => Promise<void>; reload: () => Promise<void>; closed?: boolean;
}) {
  const [selected, setSelected] = useState<Attachment>();
  const [uncertain, setUncertain] = useState(false); const [notice, setNotice] = useState('');
  const label = kind === 'review' ? '리뷰 사진' : '클레임 증빙';
  function button(title: string, disabled: boolean, action: () => void) {
    return <Pressable accessibilityRole="button" accessibilityLabel={title} accessibilityState={{ disabled }} disabled={disabled}
      onPress={action} style={{ padding: 12, backgroundColor: '#5b481f', marginVertical: 4, opacity: disabled ? 0.5 : 1 }}>
      <Text style={{ color: '#fff' }}>{title}</Text></Pressable>;
  }
  return <View>{closed ? null : <><Text>{label} · PNG/JPEG/WebP · 파일당 5MiB 이하 · 최대 5건</Text>
    {button(`${label} 선택`, busy || uncertain || !pickAttachment || items.length >= 5, () => void run(async () => {
      setSelected(undefined); setNotice(''); const file = await pickAttachment!();
      if (!file) { setNotice('파일 선택을 취소했습니다.'); return; }
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.mimeType)) throw new CustomerApiError('invalid', photoTypeMessage);
      if (file.bytes.byteLength < 1 || file.bytes.byteLength > 5 * 1024 * 1024) throw new CustomerApiError('invalid', photoSizeMessage);
      setSelected(file);
    }))}
    {selected ? <Text>선택한 파일 {selected.name} · {selected.bytes.byteLength}bytes</Text> : null}
    {uncertain ? <Text>업로드 결과가 불명확하여 같은 파일·요청 키로 재시도합니다.</Text> : null}
    {button(`${label} 업로드`, busy || !selected, () => void run(async () => {
      try { await api.uploadAttachment(kind, targetId, selected!); }
      catch (error) { if (error instanceof CustomerApiError && error.code === 'offline') setUncertain(true); throw uploadFailure(error); }
      setSelected(undefined); setUncertain(false); setNotice('서버 첨부 접수 · 검사·공개·심사 완료 아님');
      await reload();
    }))}
    {button(`${label} 첨부 새로고침`, busy, () => void run(reload))}
    {notice ? <Text>{notice}</Text> : null}</>}
    <Text>서버 첨부 {items.length}건</Text>
    {items.map((item, i) => <View key={item.id}>
      <Text>사진 {i + 1}{item.scanStatus ? ` · ${scanStatusName(item.scanStatus)}` : ''}</Text>
      <Image accessibilityLabel={`${label} ${i + 1}`} source={{ uri: api.attachmentUrl(kind, targetId, item.id), cache: 'reload' }}
        style={{ width: '100%', height: 180, resizeMode: 'contain' }} />
    </View>)}
  </View>;
}
