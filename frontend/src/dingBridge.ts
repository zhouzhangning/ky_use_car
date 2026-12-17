// The modular API registers the method only. Initialize the host adapters as well.
import 'dingtalk-jsapi/entry/union'
import { requestAuthCode$ } from 'dingtalk-jsapi/api/union/requestAuthCode'
export async function authorize(corpId: string, clientId: string) {
  const res = await requestAuthCode$({ corpId, clientId })
  return res.code
}
