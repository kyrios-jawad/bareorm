<script setup lang="ts">
import BenchBars from './BenchBars.vue';
import { count } from './benchmarks';

defineProps<{ pairs: Array<[title: string, on: number, off: number]> }>();
</script>

<template>
  <div class="bench-grid">
    <BenchBars
      v-for="[title, on, off] in pairs"
      :key="title"
      :title="`${title}, operations per second`"
      :bars="[{ name: 'On', value: on, label: count(on), own: true }, { name: 'Off', value: off, label: count(off) }]"
    />
  </div>
</template>
