import * as Crypto from 'expo-crypto';
import { Linking } from 'react-native';
import type { CustomerApi } from './customer-api';
import { createKakaoMockFlow,type KakaoMockFlow } from './kakao-mock-core';
export type KakaoMockBridge={flow:KakaoMockFlow;subscribe:(handler:(url:string)=>void)=>()=>void};
export const enableKakaoMock=__DEV__&&process.env.EXPO_PUBLIC_ENABLE_KAKAO_MOCK==='1';
export async function sha256(text:string){
  const hex=await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256,text,{encoding:Crypto.CryptoEncoding.HEX});
  return Uint8Array.from(hex.match(/../g)??[],part=>parseInt(part,16));
}
export function subscribeUrls(handler:(url:string)=>void){
  let active=true;
  const listener=Linking.addEventListener('url',event=>{if(active)handler(event.url);});
  void Linking.getInitialURL().then(url=>{if(active&&url)handler(url);}).catch(()=>undefined);
  return()=>{active=false;listener.remove();};
}
export function createKakaoMockBridge(api:CustomerApi):KakaoMockBridge {
  const flow=createKakaoMockFlow({api,randomBytes:()=>Crypto.getRandomBytes(32),
    digest:sha256,openUrl:url=>Linking.openURL(url)});
  // 결제 복귀 주소는 로그인 화면이 다루지 않는다
  return {flow,subscribe:handler=>subscribeUrls(url=>{if(url.startsWith('owoolmall-dev://auth/'))handler(url);})};
}
