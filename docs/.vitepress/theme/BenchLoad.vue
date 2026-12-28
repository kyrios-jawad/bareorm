<script setup lang="ts">
import { clients, count, loads, ms, names } from './benchmarks';
</script>

<template>
  <template v-for="{ rate, by } in loads" :key="rate">
    <h3 :id="`load-${rate}`">{{ count(rate) }} requests per second</h3>
    <table class="bench-table" tabindex="0">
      <thead>
        <tr><th>Client</th><th>p50</th><th>p95</th><th>p99</th><th>p99.9</th><th>CPU</th><th>Memory</th></tr>
      </thead>
      <tbody>
        <tr v-for="client in clients" :key="client">
          <td>{{ names[client] }}</td>
          <td v-if="by[client].overloaded" colspan="4">Could not keep up</td>
          <template v-else>
            <td>{{ ms(by[client].p50) }}</td>
            <td>{{ ms(by[client].p95) }}</td>
            <td>{{ ms(by[client].p99) }}</td>
            <td>{{ ms(by[client].p999) }}</td>
          </template>
          <td>{{ by[client].cpu }}%</td>
          <td>{{ by[client].memory }} MB</td>
        </tr>
      </tbody>
    </table>
  </template>
</template>
