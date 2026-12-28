<script setup lang="ts">
defineProps<{ title: string; bars: Array<{ name: string; value: number; own?: boolean }> }>();
const format = (value: number) => value.toLocaleString('en-US');
</script>

<template>
  <figure class="bench">
    <figcaption>{{ title }}</figcaption>
    <dl>
      <div v-for="bar in bars" :key="bar.name" :class="{ own: bar.own }">
        <dt>{{ bar.name }}</dt>
        <dd>
          <i :style="{ '--share': bar.value / Math.max(...bars.map((other) => other.value)) }" />
          {{ format(bar.value) }}
        </dd>
      </div>
    </dl>
  </figure>
</template>
