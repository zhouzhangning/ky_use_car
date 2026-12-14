<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref } from 'vue'
import Modal from './Modal.vue'
import { api } from './api'
import { b, navigate } from './store'

type Notice = { id: number; kind: string; body: string }
const items = ref<Notice[]>([])
const visible = ref(false)
const failed = ref(false)
let timer = 0
async function sync() {
  try {
    items.value = await api<Notice[]>('simulation/inbox')
    failed.value = false
  } catch {
    failed.value = true
  }
}
onMounted(() => {
  sync()
  timer = window.setInterval(sync, 4000)
})
onBeforeUnmount(() => clearInterval(timer))
function open() {
  visible.value = true
  sync()
}
async function follow() {
  visible.value = false
  await navigate(b.user.hr ? 'desk' : 'mine')
}
</script>
<template>
  <div class="simbar">
    <span>
      <i></i>
      钉钉模拟 · {{ b.user.name }}
    </span>
    <button @click="open">
      工作通知
      <b>{{ items.length }}</b>
      <span aria-hidden="true">›</span>
    </button>
  </div>
  <Modal v-if="visible" title="模拟工作通知" @close="visible = false">
    <small>只展示{{ b.user.name }}的最近 30 条模拟通知，未发往真实钉钉。</small>
    <p v-if="failed" class="warn">暂时无法刷新，请检查本机服务。</p>
    <div v-else-if="!items.length" class="simempty">暂无通知，办理后约 5 秒更新。</div>
    <div v-else class="simlist">
      <button v-for="m in items" :key="m.id" @click="follow">
        <strong>{{ m.body.split('。')[0] }}</strong>
        <span>{{ b.user.hr ? '查看调度' : '查看我的用车' }}　›</span>
      </button>
    </div>
  </Modal>
</template>
<style scoped>
.simbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  margin: 0 0 14px;
  padding: 0 12px;
  background: #e5effa;
  border: 1px solid #c8dcee;
  border-radius: 8px;
  font-size: 13px;
  color: #234765;
  font-weight: 600;
}
.simbar i {
  display: inline-block;
  margin-right: 8px;
  border-radius: 50%;
  width: 7px;
  height: 7px;
  background: #2e71ad;
  vertical-align: 2px;
}
.simbar button {
  display: flex;
  align-items: center;
  gap: 6px;
  background: transparent;
  border: 0;
  color: #174f84;
  font-size: 13px;
  padding: 8px 0;
}
.simbar b {
  padding: 1px 6px;
  background: #215684;
  color: white;
  border-radius: 9px;
  font-size: 11px;
}
.simbar button span {
  font-size: 19px;
  line-height: 1;
}
.simlist {
  display: grid;
  gap: 10px;
  max-height: 55dvh;
  overflow-y: auto;
}
.simlist button {
  height: auto;
  display: grid;
  gap: 6px;
  text-align: left;
  white-space: normal;
  justify-content: start;
  line-height: 1.6;
  padding: 12px;
  background: #f5f8fc;
  border: 1px solid #dde7f2;
  font-size: 14px;
}
.simlist button span {
  font-size: 12px;
  color: #225b96;
}
.simempty {
  padding: 20px 0;
  color: #60788e;
}
@media (max-width: 360px) {
  .simbar {
    padding: 0 7px;
    font-size: 12px;
  }
}
</style>
