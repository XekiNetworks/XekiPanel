<script setup lang="ts">
const props = withDefaults(
  defineProps<{ modelValue: boolean; disabled?: boolean; loading?: boolean; label?: string }>(),
  { disabled: false, loading: false, label: '' },
);
const emit = defineEmits<{ 'update:modelValue': [value: boolean] }>();

function toggle() {
  if (props.disabled || props.loading) return;
  emit('update:modelValue', !props.modelValue);
}
</script>

<template>
  <button
    type="button"
    role="switch"
    :aria-checked="modelValue"
    :aria-label="label || undefined"
    :disabled="disabled || loading"
    class="relative inline-flex h-[18px] w-8 shrink-0 items-center rounded-full border transition-colors duration-160 ease-out focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--app-accent)] disabled:cursor-not-allowed disabled:opacity-50"
    :class="
      modelValue
        ? 'border-[var(--app-accent)] bg-[var(--app-accent)]'
        : 'border-[var(--app-line-strong)] bg-[var(--app-panel-3)]'
    "
    @click="toggle"
  >
    <span
      class="block size-3 rounded-full bg-[var(--app-panel)] shadow-[0_1px_2px_rgba(0,0,0,0.18)] transition-transform duration-160 ease-out"
      :class="modelValue ? 'translate-x-[15px]' : 'translate-x-[2px]'"
    />
    <span v-if="loading" class="absolute inset-0 m-auto size-2.5 animate-spin rounded-full border border-current border-t-transparent opacity-70" />
  </button>
</template>
