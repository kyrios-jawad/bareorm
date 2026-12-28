<script setup lang="ts">
import { ref } from 'vue';

const command = 'npm install bareorm';
const copied = ref(false);
async function copy() {
  await navigator.clipboard.writeText(command);
  copied.value = true;
  setTimeout(() => (copied.value = false), 2000);
}
</script>

<template>
  <div class="install">
    <code>{{ command }}</code>
    <button type="button" @click="copy"><span aria-live="polite">{{ copied ? 'Copied' : 'Copy' }}</span></button>
  </div>
</template>
