<script setup lang="ts">
import { clients, tests } from '../../data/benchmarks.json';
</script>

<template>
  <table class="bench-table" tabindex="0">
    <thead>
      <tr><th>Test</th><th v-for="client in clients" :key="client">{{ client }}</th></tr>
    </thead>
    <tbody>
      <tr v-for="test in tests" :key="test.name">
        <td>{{ test.name }}</td>
        <td v-for="(value, i) in test.ops" :key="i" :class="{ best: value === Math.max(...test.ops) }">
          {{ value.toLocaleString('en-US') }}
        </td>
      </tr>
    </tbody>
  </table>
</template>
