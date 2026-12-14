<script setup lang="ts">
import { ref, onMounted, onUnmounted } from 'vue'
import { state } from './store'
defineProps<{ title: string; confirm?: string; error?: string }>()
const emit = defineEmits<{ close: []; submit: [] }>()
const dialog = ref<HTMLDialogElement>()
onMounted(() => dialog.value?.showModal())
onUnmounted(() => dialog.value?.close())
</script>
<template>
  <dialog ref="dialog" @cancel.prevent="!state.busy && emit('close')" aria-labelledby="dialogTitle">
    <form @submit.prevent="emit('submit')">
      <div class="row">
        <h2 id="dialogTitle">{{ title }}</h2>
        <button
          type="button"
          class="icon"
          aria-label="关闭"
          :disabled="state.busy"
          @click="emit('close')"
        >
          <Icon name="X" />
        </button>
      </div>
      <slot />
      <div v-if="error" id="problem" class="warn" role="alert">{{ error }}</div>
      <button v-if="confirm" class="wide primary" :disabled="state.busy">{{ confirm }}</button>
    </form>
  </dialog>
</template>
