<script setup lang="ts">
import { computed } from 'vue';

const props = withDefaults(defineProps<{ value: number | null | undefined; thin?: boolean }>(), {
  thin: false,
});

const clamped = computed(() => {
  if (props.value === null || props.value === undefined || !Number.isFinite(props.value)) return 0;
  return Math.min(100, Math.max(0, props.value));
});

const tone = computed(() => {
  const value = props.value;
  if (value === null || value === undefined) return 'empty';
  if (value >= 90) return 'danger';
  if (value >= 75) return 'warn';
  return 'accent';
});
</script>

<template>
  <div
    class="w-full overflow-hidden rounded-[2px] bg-[var(--app-panel-3)]"
    :class="thin ? 'h-[2px]' : 'h-[3px]'"
    role="presentation"
  >
    <div
      class="h-full rounded-[2px] transition-[width,background-color] duration-200 ease-out"
      :class="{
        'bg-[var(--app-accent)]': tone === 'accent',
        'bg-[var(--app-warn)]': tone === 'warn',
        'bg-[var(--app-danger)]': tone === 'danger',
        'bg-transparent': tone === 'empty',
      }"
      :style="{ width: `${clamped}%` }"
    />
  </div>
</template>
