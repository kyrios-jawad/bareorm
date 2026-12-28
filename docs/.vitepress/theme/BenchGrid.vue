<script setup lang="ts">
import { clients, tests } from '../../data/benchmarks.json';
import BenchBars from './BenchBars.vue';

const props = defineProps<{ group?: string; only?: string[] }>();
const shown = tests.filter(({ name, group }) => (props.only ? props.only.includes(name) : group === props.group));
const bars = (ops: number[]) =>
  ops.map((value, i) => ({ name: clients[i]!, value, own: i === 0 })).sort((a, b) => b.value - a.value);
</script>

<template>
  <div class="bench-grid">
    <BenchBars v-for="test in shown" :key="test.name" :title="test.name" :bars="bars(test.ops)" />
  </div>
</template>
