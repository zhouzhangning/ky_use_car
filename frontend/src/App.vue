<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref, watch } from 'vue'
import { b, cfg, draft, start, refresh, navigate, load, show, state, popup, fail } from './store'
import { keepDraft } from './phoneDraft'
import { useCloudRefresh } from './cloudRefresh'
import {
  api,
  identity,
  switchUser,
  reconnect,
  reconnectMessage,
  expiredRead,
  inDingTalk,
  LoginDenied,
} from './api'
import { time, full, message, ongoing } from './format'
import type { Tab } from './types'
import Reminders from './Reminders.vue'
import Employee from './Employee.vue'
import Dispatch from './Dispatch.vue'
import Fleet from './Fleet.vue'
import People from './People.vue'
import Report from './Report.vue'
import Actions from './Actions.vue'
import SimulationInbox from './SimulationInbox.vue'
const cloud = import.meta.env.MODE === 'cloud'
const phone = cloud || import.meta.env.MODE === 'phone'
const code = ref(''),
  error = ref('')
const loggedOut = !phone && sessionStorage.getItem('fleet-explicit-logout')
function retry() {
  sessionStorage.removeItem('fleet-explicit-logout')
  location.reload()
}
const scanning = ref(false)
const verifying = ref(false)
const suspended = ref(false)
const checking = computed(() => inDingTalk && (verifying.value || suspended.value))
// DingTalk's native contact picker backgrounds the webview. Keep the editor
// in memory, but remove its dialogs until the same administrator is verified.
const peopleOwner = ref('')
const activeAdmin = computed(() => {
  const user = cfg.value?.user
  if (
    checking.value ||
    reconnect.value ||
    !state.ready ||
    state.pendingTab ||
    state.tab !== 'cars' ||
    !user?.admin ||
    !user.hr ||
    !b.user?.admin ||
    !b.user.hr ||
    b.user.id !== user.id
  )
    return ''
  const ding = cfg.value?.ding
  return JSON.stringify([ding?.corpId, ding?.clientId, user.id, user.rev])
})
watch([checking, activeAdmin], ([pending, admin]) => {
  if (!pending && admin !== peopleOwner.value) peopleOwner.value = ''
})
const denied = ref(false)
const signedOut = ref(inDingTalk && location.hash === '#signed-out')
const preferAuthorization = computed(() => !!error.value && !denied.value && !signedOut.value)
const problems: Record<string, string> = {
  state: '授权已过期或窗口不匹配，请重新扫码。',
  cancelled: '授权已取消，可以重新扫码。',
  org: '请使用「ZZ测试」组织的授权账号扫码。',
  owner: '此测试库仅允许已绑定的钉钉账号进入。',
  directory: '暂未能核验钉钉通讯录，请稍后重试或联系管理员检查应用权限。',
  scope: '当前账号不在用车开放范围内，请联系管理员核对部门。',
  department: '未能确定用车部门，请联系管理员指定所属部门后再登录。',
  inactive: '钉钉账号尚未激活或已停用，请联系管理员。',
  missing: '企业通讯录中查不到该账号，请联系管理员。',
  conflict: '钉钉身份与原记录不一致，请联系管理员核实。',
  disabled: '用车账号已停用，请联系系统管理员核实后恢复。',
  token: '授权码校验失败，请重新扫码并确认授权。',
  info: '无法读取钉钉身份，请确认个人信息读权限已开通。',
  network: '电脑暂时无法连接钉钉，请检查网络后重新扫码。',
  error: '未能完成绑定，请重试。',
}
if (phone) {
  document.title = '用车申请Plus'
  problems.state = '登录请求已过期，请在原窗口重新授权。'
  problems.cancelled = '已取消授权。'
  problems.org = '请切换到应用所属组织后登录。'
  problems.token = '钉钉未接受本次授权，请重新登录。'
  problems.network = cloud
    ? '钉钉返回的身份信息无法解析，请稍后重试。'
    : '电脑未能连接钉钉，请检查网络后重试。'
  problems.exchange = '云端连接钉钉授权服务超时，请稍后重试。'
  problems.profile = '云端连接钉钉个人信息服务失败，请稍后重试。'
  problems.owner = '当前账号尚未获得用车权限。'
}
if (location.hash.startsWith('#login-')) {
  error.value = problems[location.hash.slice(7)] || problems.error
  history.replaceState(null, '', '/')
}
async function enter(mode: 'auto' | 'resume' | 'manual' = 'auto') {
  if (verifying.value || scanning.value || state.busy) return
  verifying.value = true
  denied.value = false
  reconnect.value = expiredRead.value = false
  reconnectMessage.value = ''
  state.ready = false
  popup.value = undefined
  state.month = state.calendar = false
  if (mode !== 'manual') {
    error.value = ''
    if (signedOut.value) {
      signedOut.value = false
      history.replaceState(null, '', location.pathname + location.search)
    }
  }
  try {
    await start(mode)
  } catch (e) {
    denied.value = e instanceof LoginDenied
    error.value = message(e)
  } finally {
    verifying.value = false
  }
}
function suspend() {
  if (!cfg.value?.ding?.workbench || !cfg.value.user || verifying.value || scanning.value) return
  suspended.value = true
  state.ready = false
}
function resumeEntry() {
  if (document.hidden) return suspend()
  if (!suspended.value || state.busy || verifying.value) return
  suspended.value = false
  void enter('resume')
}
if (inDingTalk) {
  // A read may reconnect once. Never replay a command after a timeout or expired session.
  let retryAfter = 0
  watch(expiredRead, (expired) => {
    if (
      expired &&
      cfg.value?.ding?.workbench &&
      !state.busy &&
      !document.hidden &&
      !verifying.value &&
      Date.now() >= retryAfter
    ) {
      retryAfter = Date.now() + 15000
      void enter('resume')
    }
  })
  watch(
    () => state.busy,
    (busy) => {
      if (!busy && suspended.value) resumeEntry()
    }
  )
}
async function scan() {
  if (scanning.value || state.busy) return
  error.value = ''
  scanning.value = true
  try {
    if (phone) {
      // The previous login page may be restored from the webview's back stack.
      // Refresh CSRF and check for a still-authenticated session before OAuth.
      if ((reconnect.value || cfg.value?.ding?.workbench) && state.tab === 'apply' && b.user)
        keepDraft(draft.value, b.user.id)
      popup.value = undefined
      state.ready = false
      state.focus = ''
      await start('manual')
      reconnect.value = false
      reconnectMessage.value = ''
      if (cfg.value?.user) {
        scanning.value = false
        return
      }
    }
    const { url } = await api<{ url: string }>('scan/start', {})
    if (new URL(url).origin !== 'https://login.dingtalk.com') throw new Error('登录地址异常')
    if (phone) location.replace(url)
    else {
      sessionStorage.removeItem('fleet-explicit-logout')
      location.assign(url)
    }
  } catch (e) {
    error.value = message(e)
    scanning.value = false
  }
}
let timer = 0
if (cloud) useCloudRefresh()
async function resumePage(event: PageTransitionEvent) {
  if (!phone || !event.persisted) return
  if (suspended.value) return resumeEntry()
  if (cfg.value?.user) return refresh()
  scanning.value = false
  await enter(signedOut.value || error.value ? 'manual' : 'auto')
}
onMounted(async () => {
  try {
    if (!cloud) {
      timer = window.setInterval(refresh, 15000)
      document.addEventListener('visibilitychange', refresh)
      window.addEventListener('online', refresh)
    }
    window.addEventListener('pageshow', resumePage)
    if (inDingTalk) {
      document.addEventListener('visibilitychange', resumeEntry, true)
      window.addEventListener('pagehide', suspend)
    }
    await enter(signedOut.value || error.value ? 'manual' : 'auto')
  } catch (e) {
    error.value = message(e)
  }
})
onBeforeUnmount(() => {
  clearInterval(timer)
  document.removeEventListener('visibilitychange', refresh)
  window.removeEventListener('online', refresh)
  window.removeEventListener('pageshow', resumePage)
  document.removeEventListener('visibilitychange', resumeEntry, true)
  window.removeEventListener('pagehide', suspend)
})
const navigation = computed<[Tab, string][]>(() =>
  b.user.hr && (!phone || cloud)
    ? [
        ['desk', '今日调度'],
        ['log', '统计与导出'],
        ['cars', '车队管理'],
        ['apply', '个人用车'],
      ]
    : [
        ['apply', '用车申请'],
        ['mine', '我的用车'],
        ...(cloud && cfg.value?.user?.hr ? [['desk', 'HR 管理'] as [Tab, string]] : []),
      ]
)
const target = computed(() => state.pendingTab ?? state.tab)
const tabNames: Record<Tab, string> = {
  desk: '今日调度',
  cars: '车队管理',
  log: '统计与导出',
  apply: '用车申请',
  mine: '我的用车',
}
function retryBoard() {
  return (state.failedTab ? navigate(state.failedTab) : load()).catch(fail)
}
function openTab(key: Tab) {
  const personal = cloud && b.user.hr && key === 'apply' && b.mine.some(ongoing)
  return navigate(personal ? 'mine' : key).catch(fail)
}
async function login() {
  try {
    await api('login', { code: code.value })
    location.reload()
  } catch (e) {
    error.value = message(e)
  }
}
async function logout() {
  await api('logout', {})
  if (inDingTalk && cfg.value?.ding?.automatic)
    history.replaceState(null, '', location.pathname + location.search + '#signed-out')
  if (phone) keepDraft()
  else if (cfg.value?.ding) sessionStorage.setItem('fleet-explicit-logout', '1')
  location.reload()
}
</script>
<template>
  <div v-if="checking" class="empty" role="status">正在确认钉钉身份…</div>
  <section v-else-if="phone && reconnect" class="panel login">
    <h2>需要重新连接</h2>
    <p>{{ reconnectMessage || '请重新连接以确认登录状态。' }}系统不会自动提交申请或还车。</p>
    <p v-if="error" class="warn" role="alert">{{ error }}</p>
    <button
      class="primary"
      type="button"
      :disabled="scanning || state.busy"
      @click="cfg?.ding?.workbench ? enter('resume') : scan()"
    >
      {{ scanning ? '正在连接…' : '重新连接' }}
    </button>
  </section>
  <section v-else-if="cfg?.ding && !cfg.user" class="panel login">
    <div class="brand">
      <span class="mark"><Icon name="CarFront" /></span>
      用车申请Plus
    </div>
    <p v-if="error" class="warn" role="alert">{{ error }}</p>
    <template v-if="cfg.ding.scan">
      <h2>{{ signedOut ? '已安全退出' : cfg.ding.test ? 'ZZ测试 · 钉钉登录' : '员工登录' }}</h2>
      <p v-if="phone">
        {{
          cfg.ding.automatic ? '请使用公司钉钉账号，首次登录将自动登记。' : '请使用已绑定的钉钉账号。'
        }}
      </p>
      <p v-else>用手机钉钉扫描电脑上的授权码。首次登录需在电脑上确认钉钉身份。</p>
      <button
        v-if="!denied && (!cfg.ding.workbench || preferAuthorization)"
        type="button"
        class="primary"
        :disabled="scanning"
        @click="scan"
      >
        {{ scanning ? '正在打开钉钉…' : phone ? '钉钉授权登录' : '钉钉扫码登录' }}
      </button>
      <button
        v-if="cfg.ding.workbench"
        type="button"
        :class="preferAuthorization ? 'plain' : 'primary'"
        :disabled="scanning"
        @click="enter()"
      >
        {{ signedOut ? '使用当前钉钉账号登录' : '重新确认钉钉身份' }}
      </button>
      <button
        v-if="cfg.ding.workbench && !denied && !preferAuthorization"
        type="button"
        class="plain"
        :disabled="scanning"
        @click="scan"
      >
        {{ scanning ? '正在打开钉钉…' : '钉钉授权登录' }}
      </button>
      <small v-if="cfg.ding.test || !cloud">
        {{
          cloud
            ? '云端独立测试库 · 请勿填写真实业务信息'
            : phone
              ? '临时测试入口 · 请勿填入真实业务信息'
              : '本机独立测试数据 · 工作通知已关闭'
        }}
      </small>
    </template>
    <p v-else-if="!error">{{ loggedOut ? '已安全退出' : '正在确认钉钉身份…' }}</p>
    <button v-if="!cfg.ding.scan && (error || loggedOut)" type="button" class="primary" @click="retry">
      重新登录
    </button>
  </section>
  <form v-else-if="cfg && !cfg.user" class="panel login" @submit.prevent="login">
    <div class="brand">
      <span class="mark"><Icon name="CarFront" /></span>
      用车申请Plus
    </div>
    <label>
      个人访问码
      <input v-model="code" name="code" required type="password" autocomplete="current-password" />
    </label>
    <p v-if="error" class="warn">{{ error }}</p>
    <button class="primary">登录</button>
  </form>
  <div v-else-if="!state.ready" class="empty" role="status">
    {{ error || (cfg?.user ? '正在加载用车数据…' : '正在打开用车工作台…') }}
    <a v-if="error" href="/">重新打开</a>
  </div>
  <template v-else-if="cfg">
    <header>
      <div class="headbar">
        <div class="brand">
          <span class="mark"><Icon name="CarFront" /></span>
          用车申请Plus
        </div>
        <nav aria-label="主导航">
          <button
            v-for="[key, name] in navigation"
            :key="key"
            :class="{
              on:
                target === key ||
                ((!phone || cloud) && b.user.hr && key === 'apply' && target === 'mine'),
            }"
            :disabled="cloud && state.busy"
            @click="openTab(key)"
          >
            {{ name }}
          </button>
        </nav>
        <div v-if="cfg.mode === 'demo'" class="account">
          <button
            data-act="advance"
            @click="b.user.hr ? show('advance') : fail(new Error('请切换 HR 身份推进时间。'))"
          >
            <Icon name="Clock3" />
            审核 · {{ time(b.now) }}
          </button>
          <div class="identity">
            <span class="avatar">{{ b.user.name[0] }}</span>
            <select
              id="identity"
              aria-label="演示身份"
              :value="identity"
              @change="switchUser(($event.target as HTMLSelectElement).value)"
            >
              <option v-for="(name, key) in cfg.accounts" :key="key" :value="key">
                {{ name }} · {{ ['zhou', 'xu', 'he'].includes(key) ? 'HR' : '员工' }}
              </option>
            </select>
          </div>
        </div>
        <div v-else class="account">
          <b>
            <span :title="b.user.name">{{ b.user.name }}</span>
            {{ cloud ? (b.user.hr ? ' · HR' : ' · 个人') : '' }}
          </b>
          <button @click="logout().catch(fail)">
            <Icon name="LogOut" />
            退出
          </button>
        </div>
      </div>
    </header>
    <main v-if="state.pendingTab" class="empty" role="status">
      正在加载{{ tabNames[state.pendingTab] }}…
    </main>
    <main v-else :class="{ personal: ['apply', 'mine'].includes(state.tab) }">
      <p v-if="state.warning" class="warn" role="alert">
        {{ state.warning }}
        <template v-if="cloud">
          上次更新 {{ full(b.now) }}
          <button type="button" :disabled="state.busy || state.loading" @click="retryBoard">重试</button>
        </template>
      </p>
      <p v-else-if="cloud && state.loading && !state.busy" class="board-sync" role="status">
        正在更新 · 上次更新 {{ full(b.now) }}
      </p>
      <SimulationInbox v-if="cfg.mode === 'demo' && cfg.ding" />
      <Reminders />
      <Employee v-if="state.tab === 'apply' || state.tab === 'mine'" />
      <Dispatch v-else-if="state.tab === 'desk'" />
      <Fleet v-else-if="state.tab === 'cars'" @people="peopleOwner = activeAdmin" />
      <Report v-else />
    </main>
    <Actions v-if="popup && !state.pendingTab" :key="popup.type" :dialog="popup" />
  </template>
  <People v-if="peopleOwner" :paused="peopleOwner !== activeAdmin" @close="peopleOwner = ''" />
</template>
