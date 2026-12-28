<script setup lang="ts">
import BenchBars from './BenchBars.vue';
import { clients, count, names, tests } from './benchmarks';

/** Operations per second for the named tests. */
const props = defineProps<{ only: string[] }>();
const charts = tests
  .filter(({ scenario }) => props.only.includes(scenario))
  .map(({ scenario, by }) => ({
    title: scenario,
    bars: clients
      .map((client) => ({ name: names[client], value: by[client].ops, label: count(by[client].ops), own: client === 'bareorm' }))
      .sort((a, b) => b.value - a.value),
  }));
</script>

<template>
  <div class="bench-grid">
    <BenchBars v-for="chart in charts" :key="chart.title" v-bind="chart" />
  </div>
</template>
