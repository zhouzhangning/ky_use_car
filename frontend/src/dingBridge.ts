import { requestAuthCode$ } from 'dingtalk-jsapi/api/union/requestAuthCode'
export async function authorize(corpId: string, clientId: string) {
  const res = await requestAuthCode$({ corpId, clientId })
  return res.code
}
