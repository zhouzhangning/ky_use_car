<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { b, state } from './store'
import { api } from './api'
import { message } from './format'
import Modal from './Modal.vue'
defineEmits<{ close: [] }>()
interface Person {
  id: string
  rev: number
  name: string
  department: number
  hr: boolean
  active: boolean
  admin: boolean
  needsSync?: boolean
  checked: number
  issue: string
  approval: string
}
const actions = { sync: '同步', grant: '设为 HR', revoke: '撤销 HR', disable: '停用', restore: '恢复' }
type Operation = keyof typeof actions
const list = ref<Person[]>([])
const query = ref(''),
  applied = ref(''),
  page = ref(1),
  more = ref(false)
const error = ref(''),
  notice = ref(''),
  loading = ref(false)
const confirm = ref<{ person: Person; op: Operation }>()
const stamp = (ms: number) => new Date(ms + 8 * 3600000).toISOString().slice(5, 16).replace('T', ' ')
async function search(n = 1, term = query.value.trim(), feedback = '') {
  if (loading.value || state.busy) return
  loading.value = true
  error.value = ''
  notice.value = feedback
  try {
    const data = await api<{ people: Person[]; more: boolean }>(
      'hr/people?' + new URLSearchParams({ q: term, page: String(n) })
    )
    page.value = n
    applied.value = term
    list.value = data.people
    more.value = data.more
  } catch (e) {
    list.value = []
    more.value = false
    error.value = message(e)
  } finally {
    loading.value = false
  }
}
async function act(p: Person, op: Operation) {
  if (loading.value || state.busy) return
  if (op !== 'sync' && !confirm.value) {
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
      operation: op,
      scope: 'hr',
    })
    feedback = p.name + ' · ' + result.message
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
onMounted(() => search())
</script>
<template>
  <Modal title="人员与权限" :error="error" @close="$emit('close')" @submit="!confirm && search()">
    <template v-if="confirm">
      <div class="recap">
        <b>
          {{ confirm.person.name }} · 部门 {{ confirm.person.department }} · 用车号
          {{ confirm.person.id.slice(0, 8) }}
        </b>
        <p>
          {{
            confirm.op === 'disable'
              ? '立即退出所有设备，移除 HR 权限，保留历史和在途用车。'
              : confirm.op === 'restore'
                ? '重新核验钉钉身份。普通员工恢复后需另行授予 HR 权限。'
                : confirm.op === 'grant'
                  ? '可查看全员用车、调度车辆和导出报表，不能管理人员权限。'
                  : '移除调度和报表权限，保留个人用车记录。'
          }}
        </p>
      </div>
      <div class="row">
        <button type="button" :disabled="state.busy" @click="confirm = undefined">取消</button>
        <button
          type="button"
          class="primary"
          :disabled="state.busy"
          @click="act(confirm.person, confirm.op)"
        >
          确认{{ actions[confirm.op] }}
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
      <small>只显示已登记人员。更改权限后，相关人员需重新登录。</small>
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
                    : p.admin
                      ? '系统管理员'
                      : p.hr
                        ? 'HR'
                        : '员工'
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
            <template v-if="!p.admin && !p.needsSync && p.id !== b.user.id">
              <button
                type="button"
                class="soft"
                :disabled="state.busy"
                @click="act(p, p.hr ? 'revoke' : 'grant')"
              >
                {{ p.hr ? '撤销 HR' : '设为 HR' }}
              </button>
              <button type="button" :disabled="state.busy" @click="act(p, 'disable')">停用</button>
            </template>
          </div>
          <button v-else type="button" class="soft" :disabled="state.busy" @click="act(p, 'restore')">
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
</style>
