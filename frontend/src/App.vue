<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref } from 'vue'
import { b, cfg, draft, start, refresh, navigate, show, state, popup, fail } from './store'
import { keepDraft } from './phoneDraft'
import { useCloudRefresh } from './cloudRefresh'
import { api, identity, switchUser, reconnect, reconnectMessage } from './api'
import { time, message, ongoing } from './format'
import type { Tab } from './types'
import Reminders from './Reminders.vue'
import Employee from './Employee.vue'
import Dispatch from './Dispatch.vue'
import Fleet from './Fleet.vue'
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
async function scan() {
  if (scanning.value || state.busy) return
  error.value = ''
  scanning.value = true
  try {
    if (phone) {
      // The previous login page may be restored from the webview's back stack.
      // Refresh CSRF and check for a still-authenticated session before OAuth.
      if (reconnect.value && state.tab === 'apply') keepDraft(draft.value, b.user.id)
      popup.value = undefined
      state.ready = false
      state.focus = ''
      await start()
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
  if (cfg.value?.user) return refresh()
  scanning.value = false
  try {
    await start()
  } catch (e) {
    error.value = message(e)
  }
}
onMounted(async () => {
  try {
    if (!cloud) {
      timer = window.setInterval(refresh, 15000)
      document.addEventListener('visibilitychange', refresh)
      window.addEventListener('online', refresh)
    }
    window.addEventListener('pageshow', resumePage)
    await start()
  } catch (e) {
    error.value = message(e)
  }
})
onBeforeUnmount(() => {
  clearInterval(timer)
  document.removeEventListener('visibilitychange', refresh)
  window.removeEventListener('online', refresh)
  window.removeEventListener('pageshow', resumePage)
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
  if (phone) keepDraft()
  else if (cfg.value?.ding) sessionStorage.setItem('fleet-explicit-logout', '1')
  location.reload()
}
</script>
<template>
  <section v-if="phone && reconnect" class="panel login">
    <h2>需要重新连接</h2>
    <p>{{ reconnectMessage || '请重新连接以确认登录状态。' }}系统不会自动提交申请或还车。</p>
    <p v-if="error" class="warn" role="alert">{{ error }}</p>
    <button class="primary" type="button" :disabled="scanning || state.busy" @click="scan">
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
      <h2>{{ cfg.ding.test ? 'ZZ测试 · 钉钉登录' : '员工登录' }}</h2>
      <p v-if="phone">
        {{
          cfg.ding.automatic ? '请使用公司钉钉账号，首次登录将自动登记。' : '请使用已绑定的钉钉账号。'
        }}
      </p>
      <p v-else>用手机钉钉扫描电脑上的授权码。首次登录需在电脑上确认钉钉身份。</p>
      <button type="button" class="primary" :disabled="scanning" @click="scan">
        {{ scanning ? '正在打开钉钉…' : phone ? '钉钉授权登录' : '钉钉扫码登录' }}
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
  <div v-else-if="!state.ready" class="empty">
    {{ error || '正在打开用车工作台…' }}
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
                state.tab === key ||
                ((!phone || cloud) && b.user.hr && key === 'apply' && state.tab === 'mine'),
            }"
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
    <main :class="{ personal: ['apply', 'mine'].includes(state.tab) }">
      <p v-if="state.warning" class="warn">{{ state.warning }}</p>
      <SimulationInbox v-if="cfg.mode === 'demo' && cfg.ding" />
      <Reminders />
      <Employee v-if="state.tab === 'apply' || state.tab === 'mine'" />
      <Dispatch v-else-if="state.tab === 'desk'" />
      <Fleet v-else-if="state.tab === 'cars'" />
      <Report v-else />
    </main>
    <Actions v-if="popup" :key="popup.type" :dialog="popup" />
  </template>
</template>
