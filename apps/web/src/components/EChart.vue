<script setup lang="ts">
import { LineChart } from 'echarts/charts';
import { GridComponent, TooltipComponent } from 'echarts/components';
import * as echarts from 'echarts/core';
import { CanvasRenderer } from 'echarts/renderers';
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';

echarts.use([LineChart, GridComponent, TooltipComponent, CanvasRenderer]);

const props = withDefaults(defineProps<{ option: Record<string, unknown>; height?: number }>(), {
  height: 184,
});

const host = ref<HTMLDivElement | null>(null);
let chart: echarts.EChartsType | null = null;
let observer: ResizeObserver | null = null;

onMounted(() => {
  if (!host.value) return;
  chart = echarts.init(host.value, undefined, { renderer: 'canvas' });
  chart.setOption(props.option, { notMerge: true });
  observer = new ResizeObserver(() => {
    if (host.value && host.value.clientWidth > 0) chart?.resize();
  });
  observer.observe(host.value);
});

watch(
  () => props.option,
  (option) => {
    chart?.setOption(option, { notMerge: true, lazyUpdate: true });
  },
  { deep: false },
);

onBeforeUnmount(() => {
  observer?.disconnect();
  observer = null;
  chart?.dispose();
  chart = null;
});
</script>

<template>
  <div ref="host" :style="{ height: `${height}px`, width: '100%' }" />
</template>
