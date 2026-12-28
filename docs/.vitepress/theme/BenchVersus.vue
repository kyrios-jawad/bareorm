<script setup lang="ts">
import { type Client, ms, names, tests } from './benchmarks';

const props = defineProps<{ against: Client }>();
const pair = ['bareorm', props.against] as const;
</script>

<template>
  <table class="bench-table" tabindex="0">
    <thead>
      <tr>
        <th>Test</th>
        <th v-for="client in pair" :key="client">{{ names[client] }}, p50</th>
        <th v-for="client in pair" :key="client">{{ names[client] }}, p99</th>
      </tr>
    </thead>
    <tbody>
      <tr v-for="{ scenario, by } in tests" :key="scenario">
        <td>{{ scenario }}</td>
        <td v-for="client in pair" :key="client">{{ ms(by[client].p50) }}</td>
        <td v-for="client in pair" :key="client">{{ ms(by[client].p99) }}</td>
      </tr>
    </tbody>
  </table>
</template>
