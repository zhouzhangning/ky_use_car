<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { b, state } from './store'
import { api } from './api'
import { message } from './format'
import Modal from './Modal.vue'
import PersonPicker from './PersonPicker.vue'
import ApprovalCopies from './ApprovalCopies.vue'
import type { Person, PeoplePage } from './people'
defineProps<{ paused: boolean }>()
defineEmits<{ close: [] }>()
const sub = ref<'find' | 'copies'>()
const copyCount = ref<number>()
const roles = [
  { op: 'revoke', label: '员工', detail: '申请用车，查看自己的记录。' },
  { op: 'grant', label: '调度员', detail: '管理车辆与用车规则，派车、收车，查看全员记录和导出报表。' },
  { op: 'promote', label: '管理员', detail: '具备调度员权限，还可管理普通员工和调度员。' },
] as const
type Role = (typeof roles)[number]['op']
const currentRole = (p: Person): Role => (p.admin ? 'promote' : p.hr ? 'grant' : 'revoke')
const roleLabel = (op: Role) => roles.find((r) => r.op === op)!.label
const actions = { sync: '同步', disable: '停用', restore: '恢复' }
type Operation = keyof typeof actions
const canAssignAdmins = ref(false)
const selected = ref<Role>('revoke')
function canEdit(p: Person) {
  return p.id !== b.user.id && !p.primary && !p.needsSync && (!p.admin || canAssignAdmins.value)
}
const list = ref<Person[]>([])
const query = ref(''),
  applied = ref(''),
  page = ref(1),
  more = ref(false)
const error = ref(''),
  notice = ref(''),
  loading = ref(false)
const confirm = ref<{ person: Person; op: Operation | 'role' }>()
function chooseRole(person: Person) {
  selected.value = currentRole(person)
  confirm.value = { person, op: 'role' }
  error.value = notice.value = ''
}
const stamp = (ms: number) => new Date(ms + 8 * 3600000).toISOString().slice(5, 16).replace('T', ' ')
async function search(n = 1, term = query.value.trim(), feedback = '') {
  if (loading.value || state.busy) return
  loading.value = true
  error.value = ''
  notice.value = feedback
  try {
    const data = await api<PeoplePage>('hr/people?' + new URLSearchParams({ q: term, page: String(n) }))
    page.value = n
    applied.value = term
    list.value = data.people
    canAssignAdmins.value = data.canAssignAdmins
    copyCount.value = data.copyCount
    more.value = data.more
  } catch (e) {
    list.value = []
    canAssignAdmins.value = false
    copyCount.value = undefined
    more.value = false
    error.value = message(e)
  } finally {
    loading.value = false
  }
}
async function act(p: Person, op: Operation | 'role') {
  if (loading.value || state.busy) return
  if (op === 'role' && (!canEdit(p) || selected.value === currentRole(p))) return
  if (op !== 'sync' && op !== 'role' && !confirm.value) {
    confirm.value = { person: p, op }
    error.value = notice.value = ''
    return
  }
  state.busy = true
  let feedback = ''
  try {
    const result = await api<{ message: string }>('hr/people', {
      id: p.id,
      rev: p.rev,
      operation: op === 'role' ? selected.value : op,
      scope: 'hr',
    })
    feedback =
      p.name +
      ' · ' +
      (op === 'role' ? '已设为' + roleLabel(selected.value) + '，请本人重新登录' : result.message)
  } catch (e) {
    error.value = message(e)
    notice.value = ''
    return
  } finally {
    state.busy = false
    confirm.value = undefined
  }
  await search(page.value, applied.value, feedback)
}
function pick(p: Person) {
  sub.value = undefined
  query.value = p.id.slice(0, 8)
  list.value = [p]
  page.value = 1
  more.value = false
  applied.value = query.value
  error.value = notice.value = ''
}
function all() {
  query.value = ''
  search()
}
onMounted(() => search())
</script>
<template>
  <PersonPicker v-if="sub === 'find'" :paused="paused" @back="sub = undefined" @pick="pick" />
  <ApprovalCopies
    v-else-if="sub === 'copies' && canAssignAdmins && copyCount !== undefined"
    :paused="paused"
    @back="sub = undefined"
    @count="copyCount = $event"
  />
  <Modal
    v-else-if="!paused"
    :title="confirm?.op === 'role' ? '改角色' : '人员与权限'"
    :error="error"
    @close="$emit('close')"
    @submit="!confirm && search()"
  >
    <template v-if="confirm">
      <div class="recap">
        <div class="member-title">
          <strong>{{ confirm.person.name }}</strong>
          <small v-if="confirm.op === 'role'">当前为{{ roleLabel(currentRole(confirm.person)) }}</small>
        </div>
        <small>部门 {{ confirm.person.department }} · 用车号 {{ confirm.person.id.slice(0, 8) }}</small>
        <p v-if="confirm.op === 'disable'">立即退出所有设备，收回网页授予的权限，保留历史和在途用车。</p>
        <p v-else-if="confirm.op === 'restore'">重新核验钉钉身份。恢复后需重新授予网页角色。</p>
      </div>
      <fieldset v-if="confirm.op === 'role'" class="choices" :disabled="state.busy">
        <legend>选择角色</legend>
        <template v-for="r in roles" :key="r.op">
          <label v-if="r.op !== 'promote' || canAssignAdmins" :class="{ chosen: selected === r.op }">
            <input type="radio" name="role" v-model="selected" :value="r.op" />
            <span>
              <b>{{ r.label }}</b>
              <small>{{ r.detail }}</small>
            </span>
          </label>
        </template>
        <small>保存后本人需重新登录。钉钉审批人保持不变。</small>
      </fieldset>
      <div class="row">
        <button type="button" :disabled="state.busy" @click="confirm = undefined">取消</button>
        <button
          type="button"
          class="primary"
          :disabled="state.busy || (confirm.op === 'role' && selected === currentRole(confirm.person))"
          @click="act(confirm.person, confirm.op)"
        >
          {{ confirm.op === 'role' ? '保存角色' : '确认' + actions[confirm.op] }}
        </button>
      </div>
    </template>
    <template v-else>
      <div class="lookup">
        <input
          type="search"
          v-model="query"
          maxlength="100"
          aria-label="姓名、用车号或部门编号"
          placeholder="姓名、用车号或部门编号"
        />
        <button class="soft" :disabled="loading || state.busy">查询</button>
      </div>
      <div class="row tools">
        <button type="button" class="text" :disabled="loading || state.busy" @click="sub = 'find'">
          <Icon name="Users" />
          组织架构
          <Icon name="ChevronRight" />
        </button>
        <button
          v-if="canAssignAdmins && copyCount !== undefined"
          type="button"
          class="text"
          :disabled="loading || state.busy"
          @click="sub = 'copies'"
        >
          审批抄送 · {{ copyCount }} 人
          <Icon name="ChevronRight" />
        </button>
      </div>
      <div v-if="applied" class="row">
        <small>同名请核对部门和用车号。</small>
        <button type="button" class="text" @click="all" :disabled="state.busy || loading">
          全部人员
        </button>
      </div>
      <small v-else>仅列出已登录人员，同名请核对用车号。</small>
      <p v-if="notice" role="status">{{ notice }}</p>
      <div v-if="loading" role="status">正在加载…</div>
      <div v-else-if="!list.length && !error" class="empty">没有匹配的人员</div>
      <div v-else class="people">
        <article v-for="p in list" :key="p.id">
          <div class="person-name">
            <strong>{{ p.name }}</strong>
            <small>
              {{
                !p.active
                  ? '已停用'
                  : p.needsSync
                    ? '待同步'
                    : p.primary
                      ? '初始管理员'
                      : roleLabel(currentRole(p))
              }}
            </small>
          </div>
          <small>部门 {{ p.department }} · 用车号 {{ p.id.slice(0, 8) }}</small>
          <small>{{ p.approval }} · {{ stamp(p.checked) }} 核验</small>
          <p v-if="p.issue" class="warn">{{ p.issue }}</p>
          <div class="controls" v-if="p.active">
            <button type="button" class="text" :disabled="state.busy" @click="act(p, 'sync')">
              同步
            </button>
            <template v-if="canEdit(p)">
              <button type="button" class="soft" :disabled="state.busy" @click="chooseRole(p)">
                改角色
              </button>
              <button type="button" :disabled="state.busy" @click="act(p, 'disable')">停用</button>
            </template>
          </div>
          <button
            v-else-if="!p.primary || canAssignAdmins"
            type="button"
            class="soft"
            :disabled="state.busy"
            @click="act(p, 'restore')"
          >
            恢复
          </button>
        </article>
      </div>
      <div v-if="more || page > 1" class="row">
        <button
          type="button"
          :disabled="page === 1 || loading || state.busy"
          @click="search(page - 1, applied)"
        >
          上一页
        </button>
        第 {{ page }} 页
        <button
          type="button"
          :disabled="!more || loading || state.busy"
          @click="search(page + 1, applied)"
        >
          下一页
        </button>
      </div>
    </template>
  </Modal>
</template>
<style scoped>
.member-title {
  display: flex;
  align-items: baseline;
  gap: 10px;
  margin-bottom: 3px;
  flex-wrap: wrap;
}
.member-title strong {
  font-size: 16px;
  color: var(--ink);
}
.choices {
  display: grid;
  min-width: 0;
  gap: 8px;
  padding: 0;
  border: 0;
}
.choices legend {
  margin-bottom: 8px;
  font-weight: 600;
}
.choices label {
  display: flex;
  align-items: center;
  gap: 12px;
  border: 1px solid var(--line);
  border-radius: 10px;
  padding: 12px;
  cursor: pointer;
}
.choices label b {
  color: var(--ink);
  font-size: 14px;
}
.choices label.chosen {
  border-color: var(--blue);
  background: var(--tint);
}
.choices label.chosen b {
  color: var(--press);
}
.choices input {
  width: 18px;
  height: 18px;
  min-height: 0;
  flex: none;
  accent-color: var(--blue);
}
.choices small {
  display: block;
  margin-top: 4px;
  line-height: 1.5;
}
.lookup {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 8px;
}
.lookup input {
  min-width: 0;
  width: 100%;
}
.people {
  max-height: 52vh;
  max-height: 52dvh;
  overflow: auto;
  overscroll-behavior: contain;
}
.people article {
  border-top: 1px solid var(--line);
  display: grid;
  gap: 7px;
  padding: 12px 2px;
}
.person-name,
.controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.person-name strong {
  min-width: 0;
}
.controls button {
  min-height: 36px;
}
.tools {
  margin: -4px 0 -3px;
}
.tools .ic:last-child {
  width: 13px;
  height: 13px;
  margin-left: -4px;
}
.tools button {
  min-height: 35px;
}
@media (max-width: 370px) {
  .controls {
    gap: 4px;
  }
  .controls button {
    padding-inline: 9px;
  }
  .lookup input {
    padding-inline: 7px;
    font-size: 12px;
  }
  .tools button {
    font-size: 12px;
  }
}
@media (max-height: 740px) {
  .people {
    max-height: 45dvh;
  }
}
</style>
