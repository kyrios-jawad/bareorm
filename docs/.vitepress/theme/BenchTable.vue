<script setup lang="ts">
import { computed, ref } from 'vue';
import { clients, count, ms, names, tests } from './benchmarks';

const metrics = { p50: 'p50', p95: 'p95', p99: 'p99', p999: 'p99.9', ops: 'Operations per second' };
const metric = ref<keyof typeof metrics>('p99');
const rows = computed(() =>
  tests.map(({ scenario, by }) => {
    const values = clients.map((client) => by[client][metric.value]);
    const known = values.filter((value) => value !== null);
    return { scenario, values, best: metric.value === 'ops' ? Math.max(...known) : Math.min(...known) };
  }),
);
</script>

<template>
  <div class="bench-metrics" role="group" aria-label="Measurement">
    <button v-for="(label, key) in metrics" :key="key" type="button" :aria-pressed="metric === key" @click="metric = key">
      {{ label }}
    </button>
  </div>
  <table class="bench-table" tabindex="0">
    <thead>
      <tr><th>Test</th><th v-for="client in clients" :key="client">{{ names[client] }}</th></tr>
    </thead>
    <tbody>
      <tr v-for="row in rows" :key="row.scenario">
        <td>{{ row.scenario }}</td>
        <td v-for="(value, i) in row.values" :key="i" :class="{ best: value === row.best }">
          {{ metric === 'ops' ? count(value ?? 0) : ms(value) }}
        </td>
      </tr>
    </tbody>
  </table>
</template>
