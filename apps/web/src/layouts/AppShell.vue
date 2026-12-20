<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import ServerSwitcher from '@/components/ServerSwitcher.vue';
import TotpModal from '@/components/TotpModal.vue';
import { useTheme } from '@/composables/useTheme';
import { useAuthStore } from '@/stores/auth';
import { useNodesStore } from '@/stores/nodes';
import AppSidebar from './AppSidebar.vue';

const auth = useAuthStore();
const nodesStore = useNodesStore();
const route = useRoute();
const router = useRouter();
const { isDark, toggleTheme } = useTheme();

const mobileNavOpen = ref(false);
const totpOpen = ref(false);
const nodeId = computed(() => (typeof route.params.nodeId === 'string' ? route.params.nodeId : undefined));
const initial = computed(() => (auth.user?.username ?? 'A').slice(0, 1).toUpperCase());
const roleLabel = computed(() => {
  if (auth.user?.role === 'admin') return '管理员';
  if (auth.user?.role === 'viewer') return '只读';
  return '运维';
});

const userMenuItems = computed(() => [
  [
    {
      label: auth.user?.totpEnabled ? '两步验证 · 已启用' : '两步验证',
      icon: 'i-lucide-key-round',
      onSelect: () => {
        totpOpen.value = true;
      },
    },
  ],
  [{ label: '退出登录', icon: 'i-lucide-log-out', onSelect: () => void handleLogout() }],
]);

watch(
  () => route.fullPath,
  () => {
    mobileNavOpen.value = false;
  },
);

onMounted(async () => {
  try {
    await auth.refreshMe();
  } catch {
    if (!auth.token) return;
  }
  if (!auth.token) {
    await router.replace({ name: 'login' });
    return;
  }
  if (route.meta.adminOnly && !auth.isAdmin) {
    await router.replace({ name: 'dashboard' });
    return;
  }
  await nodesStore.init();
});

onBeforeUnmount(() => {
  nodesStore.disconnectRealtime();
});

async function handleLogout() {
  auth.logout();
  nodesStore.reset();
  await router.push({ name: 'login' });
}
</script>

<template>
  <div class="flex h-screen overflow-hidden bg-[var(--app-bg)] text-[var(--app-text)]">
    <div class="hidden h-full lg:block">
      <AppSidebar :node-id="nodeId" />
    </div>

    <Transition name="fade">
      <div
        v-if="mobileNavOpen"
        class="fixed inset-0 z-40 bg-[var(--app-overlay)] lg:hidden"
        aria-hidden="true"
        @click="mobileNavOpen = false"
      />
    </Transition>
    <Transition name="drawer">
      <div v-if="mobileNavOpen" class="fixed inset-y-0 left-0 z-50 lg:hidden">
        <AppSidebar :node-id="nodeId" @navigate="mobileNavOpen = false" />
      </div>
    </Transition>

    <div class="flex min-w-0 flex-1 flex-col">
      <header class="flex h-[52px] shrink-0 items-center gap-2 border-b border-[var(--app-line)] bg-[var(--app-panel)] px-3 sm:px-4">
        <UButton
          class="lg:hidden"
          color="neutral"
          variant="ghost"
          square
          icon="i-lucide-menu"
          aria-label="打开菜单"
          @click="mobileNavOpen = true"
        />
        <ServerSwitcher />

        <div class="ml-auto flex items-center gap-1">
          <div class="hidden items-center gap-1.5 px-2 text-[11px] text-[var(--app-text-3)] sm:flex">
            <span class="status-dot" :data-online="nodesStore.realtimeConnected" />
            <span class="font-mono">{{ nodesStore.realtimeConnected ? '实时' : '重连中' }}</span>
          </div>

          <UTooltip :text="isDark ? '浅色主题' : '深色主题'">
            <UButton
              color="neutral"
              variant="ghost"
              square
              :icon="isDark ? 'i-lucide-sun' : 'i-lucide-moon'"
              :aria-label="isDark ? '切换浅色主题' : '切换深色主题'"
              @click="toggleTheme"
            />
          </UTooltip>

          <div class="mx-1 h-5 w-px bg-[var(--app-line)]" />

          <UDropdownMenu :items="userMenuItems" :ui="{ content: 'min-w-44' }">
            <button
              type="button"
              class="flex h-8 items-center gap-2 rounded-[4px] px-1.5 text-[12px] text-[var(--app-text-2)] transition-colors duration-150 hover:bg-[var(--app-panel-2)] hover:text-[var(--app-text)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--app-accent)]"
            >
              <span
                class="flex size-6 items-center justify-center rounded-[4px] border border-[var(--app-line)] bg-[var(--app-accent-soft)] font-mono text-[10px] font-semibold uppercase text-[var(--app-accent)]"
              >
                {{ initial }}
              </span>
              <span class="hidden max-w-28 truncate sm:inline">{{ auth.user?.username ?? 'admin' }}</span>
              <span class="chip hidden md:inline-flex">{{ roleLabel }}</span>
              <UIcon name="i-lucide-chevron-down" class="size-3.5 text-[var(--app-text-3)]" />
            </button>
          </UDropdownMenu>
        </div>
      </header>

      <main class="min-h-0 flex-1" :class="route.meta.fullBleed ? 'overflow-hidden' : 'overflow-y-auto'">
        <RouterView v-slot="{ Component, route: currentRoute }">
          <div
            :key="String(currentRoute.name)"
            v-motion
            :initial="{ opacity: 0, y: 4 }"
            :enter="{ opacity: 1, y: 0, transition: { duration: 180, ease: 'easeOut' } }"
            class="h-full"
          >
            <component :is="Component" />
          </div>
        </RouterView>
      </main>
    </div>

    <TotpModal v-model:open="totpOpen" />
  </div>
</template>
