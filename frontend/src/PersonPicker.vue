<script setup lang="ts">
import { nextTick, onMounted, onBeforeUnmount, ref, watch } from 'vue'
import { api, inDingTalk } from './api'
import { message } from './format'
import Modal from './Modal.vue'
import type { PeoplePage, Person, Recipient } from './people'

const props = defineProps<{ paused: boolean; selected?: Recipient[] }>()
const emit = defineEmits<{ back: []; pick: [person: Person] }>()
const title = props.selected ? '添加抄送人' : '组织架构'
const query = ref(''),
  term = ref(''),
  error = ref(''),
  busy = ref(false)
const departments = ref<{ department: number; count: number }[]>([])
const people = ref<Person[]>([]),
  department = ref(0),
  more = ref(false),
  page = ref(1)
const native = ref(false)
let request: AbortController | undefined
onBeforeUnmount(() => {
  request?.abort()
})

// A native callback can arrive before visibilitychange, or during login.
// Wait for fresh credentials and abandon the lookup if this editor is closed.
async function whenActive(signal: AbortSignal) {
  await nextTick()
  if (signal.aborted || !props.paused) return !signal.aborted
  return new Promise<boolean>((resolve) => {
    function finish() {
      stop()
      signal.removeEventListener('abort', finish)
      resolve(!signal.aborted)
    }
    const stop = watch(
      () => props.paused,
      (paused) => {
        if (!paused) finish()
      },
      { flush: 'post' }
    )
    signal.addEventListener('abort', finish, { once: true })
  })
}

function blocked(p: Person) {
  if (!props.selected) return ''
  if (!p.active) return '已停用'
  if (p.needsSync) return '待同步'
  if (props.selected.some((x) => x.id === p.id)) return '已在名单'
  return ''
}
async function load(n = 1, dept = 0, q = query.value.trim()) {
  if (busy.value || native.value) return
  busy.value = true
  error.value = ''
  try {
    if (!q && !dept) {
      if (!departments.value.length)
        departments.value = (
          await api<{ departments: typeof departments.value }>('hr/people/departments')
        ).departments
      people.value = []
      more.value = false
    } else {
      const args = new URLSearchParams({ picker: '1', page: String(n), q })
      if (dept) args.set('department', String(dept))
      const result = await api<PeoplePage>('hr/people?' + args)
      people.value = result.people
      more.value = result.more
    }
    term.value = q
    query.value = q
    department.value = dept
    page.value = n
  } catch (e) {
    error.value = message(e)
  } finally {
    busy.value = false
  }
}
async function localList() {
  request?.abort()
  native.value = false
  if (!term.value && !department.value && !departments.value.length) {
    const note = error.value
    await load(1, 0, '')
    if (note) error.value = note
  }
}
async function openDing() {
  if (busy.value || native.value) return
  request = new AbortController()
  const { signal } = request
  native.value = true
  error.value = ''
  try {
    const bridge = await import('./dingPicker')
    if (!(await whenActive(signal))) return
    const ding = await bridge.selectContact(props.selected ? '选择一位抄送人' : '查找一位员工', signal)
    if (!ding || !(await whenActive(signal))) return
    const {
      people: [p],
    } = await api<PeoplePage>('hr/people/lookup', { scope: 'hr', ding })
    if (!(await whenActive(signal))) return
    const reason = blocked(p)
    if (reason) error.value = p.name + ' · ' + reason
    else {
      request.abort()
      emit('pick', p)
    }
  } catch (e) {
    if (signal.aborted) return
    error.value =
      e instanceof Error && /[\u4e00-\u9fa5]/.test(e.message)
        ? e.message
        : '钉钉选人暂不可用，请查询已登记人员。'
  } finally {
    if (await whenActive(signal)) await localList()
  }
}
onMounted(() => (inDingTalk ? openDing() : load()))
</script>
<template>
  <Modal v-if="!paused" :title="title" @close="emit('back')" @submit="load()">
    <div class="lookup">
      <input
        type="search"
        v-model="query"
        placeholder="姓名、用车号或部门编号"
        aria-label="搜索人员"
        maxlength="100"
        :disabled="native || busy"
      />
      <button class="soft" :disabled="native || busy">查询</button>
    </div>
    <div class="row">
      <button
        v-if="term || department"
        type="button"
        class="text"
        @click="load(1, 0, '')"
        :disabled="busy || native"
      >
        <Icon name="ChevronLeft" />
        全部部门
      </button>
      <b v-else>已登记人员</b>
      <button type="button" v-if="native" class="text" @click="localList">改用已登记人员</button>
      <button type="button" v-else-if="inDingTalk" class="text" @click="openDing" :disabled="busy">
        <Icon name="Users" />
        钉钉组织架构
      </button>
    </div>
    <p v-if="error" role="alert" class="warn">{{ error }}</p>
    <small v-if="native || busy" role="status">{{ native ? '正在打开钉钉选人…' : '正在查询…' }}</small>
    <template v-else>
      <small v-if="department">部门 {{ department }}</small>
      <small v-else-if="term">查找「{{ term }}」 · 同名请核对部门和用车号</small>
      <div class="tree" :key="department + '-' + term + '-' + page">
        <template v-if="!term && !department">
          <button
            class="leaf"
            type="button"
            v-for="d in departments"
            :key="d.department"
            @click="load(1, d.department, '')"
          >
            <Icon name="Users" />
            <b>部门 {{ d.department }}</b>
            <small>{{ d.count }} 人</small>
            <Icon name="ChevronRight" />
          </button>
          <div v-if="!departments.length && !error" class="empty">暂无登记人员</div>
        </template>
        <template v-else>
          <div class="leaf" v-for="p in people" :key="p.id">
            <div class="who-picked">
              <strong>{{ p.name }}</strong>
              <small>部门 {{ p.department }} · 用车号 {{ p.id.slice(0, 8) }}</small>
            </div>
            <small v-if="blocked(p)">{{ blocked(p) }}</small>
            <button v-else class="soft" type="button" @click="emit('pick', p)">
              {{ selected ? '添加' : '查看' }}
            </button>
          </div>
          <div v-if="!people.length" class="empty">未找到已登记人员</div>
        </template>
      </div>
      <div class="row" v-if="page > 1 || more">
        <button type="button" :disabled="page === 1" @click="load(page - 1, department, term)">
          上一页
        </button>
        第 {{ page }} 页
        <button type="button" :disabled="!more" @click="load(page + 1, department, term)">下一页</button>
      </div>
    </template>
    <small>
      {{
        selected ? '逐人添加，核对并保存后生效。' : '选择人员只会定位到该员工。'
      }}未登记的同事请先登录用车应用。
    </small>
    <div class="row">
      <button type="button" @click="emit('back')">{{ selected ? '返回编辑' : '返回人员与权限' }}</button>
      <small v-if="!inDingTalk">钉钉内可按组织层级查找</small>
    </div>
  </Modal>
</template>
<style scoped>
.lookup {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 8px;
}
.leaf {
  width: 100%;
  padding: 11px 2px;
  display: flex;
  align-items: center;
  gap: 10px;
  border: 0;
  border-top: 1px solid var(--line);
  border-radius: 0;
  box-shadow: none;
}
.leaf b,
.who-picked {
  flex: 1;
  min-width: 0;
  text-align: left;
}
.leaf > .ic:first-child {
  color: var(--blue);
}
.leaf > .ic:last-child {
  color: var(--muted);
  width: 14px;
}
.who-picked small {
  display: block;
  margin-top: 3px;
}
.tree {
  max-height: 44vh;
  max-height: min(44dvh, 360px);
  overflow: auto;
  overscroll-behavior: contain;
  border-bottom: 1px solid var(--line);
}
.leaf button {
  min-height: 36px;
}
</style>
