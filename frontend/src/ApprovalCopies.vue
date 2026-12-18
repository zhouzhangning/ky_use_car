<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { api } from './api'
import { message } from './format'
import { state } from './store'
import Modal from './Modal.vue'
import PersonPicker from './PersonPicker.vue'
import { personLabel, type Recipient } from './people'

interface List {
  version: string
  recipients: Recipient[]
}
interface Entry {
  seq: number
  happened: string
  actor: string
  detail: string
}
defineProps<{ paused: boolean }>()
const emit = defineEmits<{ back: []; count: [n: number] }>()
const endpoint = 'hr/people/copies'
const view = ref<'read' | 'edit' | 'review' | 'history' | 'discard' | 'add'>('read')
const saved = ref<List>(),
  draft = ref<Recipient[]>([]),
  history = ref<Entry[]>([])
const busy = ref(false),
  error = ref(''),
  notice = ref(''),
  locked = ref(true)
const live = computed(() => saved.value?.recipients ?? [])
const has = (rows: Recipient[], p: Recipient) => rows.some((x) => x.id === p.id)
const added = computed(() => draft.value.filter((p) => !has(live.value, p)))
const removed = computed(() => live.value.filter((p) => !has(draft.value, p)))
const diff = computed(() => added.value.length + removed.value.length)
const title = computed(
  () =>
    ({
      read: '审批抄送',
      edit: '编辑抄送名单',
      review: draft.value.length ? '核对名单变更' : '确认清空名单？',
      history: '抄送变更记录',
      discard: '放弃未保存的修改？',
      add: '添加抄送人',
    })[view.value]
)
let timer = 0
watch(
  view,
  (v) => {
    error.value = notice.value = ''
    locked.value = true
    window.clearTimeout(timer)
    if (v === 'review' || v === 'discard') timer = window.setTimeout(() => (locked.value = false), 550)
  },
  { flush: 'sync' }
)
onUnmounted(() => window.clearTimeout(timer))
function setList(list: List) {
  saved.value = list
  draft.value = list.recipients.slice()
  emit('count', list.recipients.length)
}
async function load() {
  busy.value = true
  error.value = ''
  try {
    setList(await api<List>(endpoint))
  } catch (e) {
    error.value = message(e)
  } finally {
    busy.value = false
  }
}
async function logs() {
  busy.value = true
  error.value = ''
  try {
    history.value = (await api<{ history: Entry[] }>(endpoint + '?history=1')).history
    view.value = 'history'
  } catch (e) {
    error.value = message(e)
  } finally {
    busy.value = false
  }
}
function cancel() {
  if (busy.value) return
  if (view.value === 'read') emit('back')
  else if (view.value === 'history') view.value = 'read'
  else if (view.value === 'edit') view.value = diff.value ? 'discard' : 'read'
  else view.value = 'edit'
}
function discard() {
  if (locked.value) return
  saved.value = undefined
  draft.value = []
  view.value = 'read'
  load()
}
function toggle(p: Recipient) {
  if (has(draft.value, p)) draft.value = draft.value.filter((x) => x.id !== p.id)
  else draft.value.push(p)
}
function pick(p: Recipient) {
  if (view.value !== 'add' || has(draft.value, p)) return
  draft.value.push(p)
  view.value = 'edit'
}
async function save() {
  if (view.value !== 'review' || !saved.value || !diff.value || locked.value || busy.value || state.busy)
    return
  error.value = ''
  state.busy = busy.value = true
  try {
    const updated = await api<List>(endpoint, {
      scope: 'hr',
      version: saved.value.version,
      add: added.value.map(({ id, rev }) => ({ id, rev })),
      remove: removed.value.map((p) => p.id),
      clear: draft.value.length ? 0 : 1,
    })
    setList(updated)
    view.value = 'read'
    notice.value = '名单已保存，后续审批通过时生效。'
  } catch (e) {
    error.value = message(e) + ' 请返回名单核对保存结果。'
  } finally {
    state.busy = busy.value = false
  }
}
onMounted(load)
</script>
<template>
  <PersonPicker v-if="view === 'add'" :paused="paused" :selected="draft" @pick="pick" @back="cancel" />
  <Modal v-else-if="!paused" :title="title" @close="cancel">
    <p class="warn" v-if="error" role="alert">{{ error }}</p>
    <small v-if="busy" role="status">{{ state.busy ? '正在保存…' : '正在加载…' }}</small>
    <template v-if="view === 'read'">
      <small>公司车、自用车和其它申请通过后，名单中的人会收到钉钉通知。仅初始管理员可修改。</small>
      <template v-if="saved">
        <div class="row">
          <b>当前收件人 · {{ live.length }} 人</b>
          <button type="button" class="text" :disabled="busy" @click="logs">变更记录</button>
        </div>
        <div class="cc-list">
          <article v-for="p in live" :key="p.id">
            <strong>{{ p.name }}</strong>
            <small>部门 {{ p.department }} · 用车号 {{ p.id.slice(0, 8) }}</small>
          </article>
          <div class="empty" v-if="!live.length">暂未设置收件人</div>
        </div>
        <small>仅接收通知，不增加审批或管理权限。自用车通知会显示车牌号。</small>
        <p v-if="notice" class="positive" role="status">{{ notice }}</p>
      </template>
      <div class="row">
        <button type="button" @click="cancel" :disabled="busy">返回人员与权限</button>
        <button type="button" class="primary" v-if="saved" :disabled="busy" @click="view = 'edit'">
          编辑名单
        </button>
        <button type="button" v-else-if="!busy" @click="load">重新加载</button>
      </div>
    </template>
    <template v-else-if="view === 'edit'">
      <div class="row">
        <b>拟定名单 · {{ draft.length }} 人</b>
        <button type="button" class="soft" @click="view = 'add'">
          <Icon name="Plus" />
          添加人员
        </button>
      </div>
      <small>可搜索或按组织架构找人。增删暂存，确认保存后生效。</small>
      <div class="cc-list">
        <article v-for="p in [...added, ...live]" :key="p.id">
          <div class="row">
            <div>
              <strong>{{ p.name }}</strong>
              <small v-if="has(added, p)" class="positive">待新增</small>
              <small v-else-if="has(removed, p)" class="negative">待移除</small>
              <div>
                <small>部门 {{ p.department }} · 用车号 {{ p.id.slice(0, 8) }}</small>
              </div>
            </div>
            <button type="button" :class="{ text: has(added, p) || has(removed, p) }" @click="toggle(p)">
              {{ has(added, p) || has(removed, p) ? '撤销' : '移除' }}
            </button>
          </div>
        </article>
        <div class="empty" v-if="!live.length && !added.length">请先添加人员</div>
      </div>
      <div class="row">
        <button type="button" @click="cancel">取消</button>
        <button type="button" class="primary" :disabled="!diff" @click="view = 'review'">
          核对变更{{ diff ? '（' + diff + '）' : '' }}
        </button>
      </div>
    </template>
    <template v-else-if="view === 'review'">
      <small>请核对姓名、部门和用车号。只影响后续通知，不补发历史申请。</small>
      <div class="cc-list">
        <article v-if="added.length">
          <b class="positive">新增 {{ added.length }} 人</b>
          <div v-for="p in added" :key="p.id">{{ personLabel(p) }}</div>
        </article>
        <article v-if="removed.length">
          <b class="negative">移除 {{ removed.length }} 人</b>
          <div v-for="p in removed" :key="p.id">{{ personLabel(p) }}</div>
        </article>
        <div v-if="draft.length" class="recap">
          <b>保存后共 {{ draft.length }} 人</b>
          <div v-for="p in draft" :key="p.id">{{ personLabel(p) }}</div>
        </div>
        <div v-else class="warn">清空后，所有用车申请通过时都无人收到抄送。钉钉审批照常进行。</div>
      </div>
      <div class="row">
        <button type="button" :disabled="busy" @click="cancel">返回修改</button>
        <button
          type="button"
          :class="draft.length ? 'primary' : 'destructive'"
          @click="save"
          :disabled="locked || busy || state.busy"
        >
          {{ draft.length ? '确认保存' : '确认清空名单' }}
        </button>
      </div>
    </template>
    <template v-else-if="view === 'discard'">
      <p>暂存的新增和移除将被丢弃，并重新读取最新名单。</p>
      <div class="row">
        <button type="button" @click="cancel">继续编辑</button>
        <button type="button" :disabled="locked" class="destructive" @click="discard">放弃修改</button>
      </div>
    </template>
    <template v-else-if="view === 'history'">
      <div class="cc-list">
        <article v-for="h in history" :key="h.seq">
          <b>{{ h.actor }}　{{ h.happened.replace('T', ' ') }}</b>
          <small class="detail">{{ h.detail }}</small>
        </article>
        <div v-if="!history.length" class="empty">暂无变更记录</div>
      </div>
      <div class="row">
        <button type="button" @click="cancel">返回审批抄送</button>
        <small>最近 30 条</small>
      </div>
    </template>
  </Modal>
</template>
<style scoped>
.cc-list {
  max-height: 46vh;
  max-height: 46dvh;
  overflow: auto;
  overscroll-behavior: contain;
}
.cc-list article {
  border-top: 1px solid var(--line);
  display: grid;
  gap: 5px;
  padding: 12px 2px;
}
.cc-list button {
  min-height: 36px;
}
.detail {
  white-space: pre-line;
  line-height: 1.7;
}
.positive {
  color: var(--green);
}
.negative {
  color: var(--red);
}
.destructive {
  color: white;
  background: var(--red);
  border-color: var(--red);
}
button:disabled {
  cursor: not-allowed;
}
</style>
