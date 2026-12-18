// Load only on demand so organization selection never blocks workbench sign-in.
import dd from 'dingtalk-jsapi/entry/union'
import { complexChoose$ } from 'dingtalk-jsapi/api/union/complexChoose'
import { api } from './api'

interface Signature {
  agentId: string
  corpId: string
  nonceStr: string
  timeStamp: number
  signature: string
}
let ready: Promise<Signature> | undefined
async function configure() {
  const signature = await api<Signature>('hr/people/picker', {
    scope: 'hr',
    url: location.href.split('#')[0],
  })
  return new Promise<Signature>((resolve, reject) => {
    dd.config({ ...signature, jsApiList: ['biz.contact.complexPicker'] })
    dd.error(reject)
    dd.ready(() => resolve(signature))
  })
}

export async function selectContact(title: string, signal: AbortSignal) {
  ready ??= configure().catch((e) => {
    ready = undefined
    throw e
  })
  let timer = 0
  try {
    const { corpId, agentId } = await Promise.race([
      ready,
      new Promise<never>((_, reject) => {
        timer = window.setTimeout(reject, 8500)
      }),
    ])
    window.clearTimeout(timer)
    if (signal.aborted) return
    const result = await complexChoose$({
      corpId,
      appId: agentId,
      title,
      deptId: '-1',
      startWithDepartmentId: '0',
      multiple: false,
      maxUsers: 1,
      responseUserOnly: false,
      limitTips: '请逐人选择',
      showOrgEcological: false,
      filterOrgEcological: false,
      showLabelPick: false,
      rootPage: '',
      pickedDepartments: [],
      disabledDepartments: [],
      requiredDepartments: [],
      pickedUsers: [],
      disabledUsers: [],
      requiredUsers: [],
    })
    if (result.departments?.length || result.users?.length > 1 || Number(result.selectedCount) > 1)
      throw new Error('请选择一位员工，不能选择整个部门。')
    if (!result.users?.length) return
    const u = result.users[0] as { emplId?: string; userId?: string }
    const id = u.emplId || u.userId
    if (!id || typeof id !== 'string') throw new Error('没有获取到员工身份，请使用姓名或用车号查询。')
    return id
  } catch (e) {
    if (String((e as { errorCode?: string })?.errorCode) === '-1') return
    throw e
  } finally {
    window.clearTimeout(timer)
  }
}
