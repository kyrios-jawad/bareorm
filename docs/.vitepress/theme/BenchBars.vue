<script setup lang="ts">
export interface Bar { name: string; label: string; value: number; own?: boolean }
defineProps<{ title: string; bars: Bar[] }>();
</script>

<template>
  <figure class="bench">
    <figcaption>{{ title }}</figcaption>
    <dl>
      <div v-for="bar in bars" :key="bar.name" :class="{ own: bar.own }">
        <dt>{{ bar.name }}</dt>
        <dd>
          <i :style="{ '--share': bar.value / Math.max(...bars.map((other) => other.value)) }" />
          {{ bar.label }}
        </dd>
      </div>
    </dl>
  </figure>
</template>
