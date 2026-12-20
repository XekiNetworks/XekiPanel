import { useColorMode } from '@vueuse/core';
import { computed } from 'vue';

const mode = useColorMode({
  selector: 'html',
  attribute: 'class',
  storageKey: 'xekipanel-color-mode',
  initialValue: 'dark',
  modes: { dark: 'dark', light: 'light' },
});

export function useTheme() {
  const isDark = computed(() => mode.value === 'dark');
  function toggleTheme() {
    mode.value = isDark.value ? 'light' : 'dark';
  }
  return { mode, isDark, toggleTheme };
}
