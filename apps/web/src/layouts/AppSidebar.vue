<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import { useAuthStore } from '@/stores/auth';
import { useNodesStore } from '@/stores/nodes';

const props = defineProps<{ nodeId?: string }>();
defineEmits<{ navigate: [] }>();

const route = useRoute();
const auth = useAuthStore();
const nodesStore = useNodesStore();
const activeNode = computed(() => (props.nodeId ? nodesStore.nodeById(props.nodeId) : undefined));

interface NavItem {
  label: string;
  icon: string;
  route: string;
  adminOnly?: boolean;
}

const globalNav: NavItem[] = [
  { label: '节点总览', icon: 'i-lucide-layout-grid', route: 'dashboard' },
  { label: '告警中心', icon: 'i-lucide-bell-ring', route: 'alerts' },
  { label: 'SSL 证书', icon: 'i-lucide-shield-check', route: 'certificates' },
  { label: '备份存储库', icon: 'i-lucide-database-backup', route: 'backups' },
  { label: '应用商店', icon: 'i-lucide-store', route: 'store' },
  { label: '批量执行', icon: 'i-lucide-square-terminal', route: 'batch' },
  { label: '审计日志', icon: 'i-lucide-scroll-text', route: 'audit', adminOnly: true },
  { label: '系统设置', icon: 'i-lucide-settings', route: 'settings', adminOnly: true },
];

const visibleGlobalNav = computed(() => globalNav.filter((item) => !item.adminOnly || auth.isAdmin));

const nodeNav: NavItem[] = [
  { label: '概览', icon: 'i-lucide-activity', route: 'node-overview' },
  { label: '终端', icon: 'i-lucide-terminal', route: 'node-terminal' },
  { label: '文件', icon: 'i-lucide-folder', route: 'node-files' },
  { label: '容器', icon: 'i-lucide-box', route: 'node-docker' },
  { label: '计划任务', icon: 'i-lucide-clock', route: 'node-tasks' },
  { label: '网站', icon: 'i-lucide-globe', route: 'node-sites' },
  { label: '数据库', icon: 'i-lucide-database', route: 'node-databases' },
  { label: '防火墙', icon: 'i-lucide-shield', route: 'node-firewall' },
  { label: '守护服务', icon: 'i-lucide-cog', route: 'node-services' },
  { label: '备份', icon: 'i-lucide-archive', route: 'node-backups' },
];
</script>

<template>
  <aside class="flex h-full w-[220px] shrink-0 flex-col border-r border-[var(--app-line)] bg-[var(--app-panel)]">
    <RouterLink
      to="/"
      class="flex h-[52px] shrink-0 items-center gap-2.5 border-b border-[var(--app-line)] px-4 outline-none"
      @click="$emit('navigate')"
    >
      <span class="flex size-6 items-center justify-center text-[var(--app-accent)]" aria-hidden="true">
        <svg viewBox="0 0 24 24" class="size-[22px]" fill="none">
          <rect x="2.5" y="4.5" width="19" height="3.4" rx="1.2" fill="currentColor" />
          <rect x="2.5" y="10.3" width="13" height="3.4" rx="1.2" fill="currentColor" opacity="0.66" />
          <rect x="2.5" y="16.1" width="7" height="3.4" rx="1.2" fill="currentColor" opacity="0.38" />
        </svg>
      </span>
      <span class="text-[14px] font-semibold tracking-[-0.01em] text-[var(--app-text)]">XekiPanel</span>
    </RouterLink>

    <nav class="min-h-0 flex-1 overflow-y-auto px-2.5 py-3">
      <template v-if="nodeId">
        <div class="mb-3 rounded-[6px] border border-[var(--app-line)] bg-[var(--app-panel-2)] px-2.5 py-2">
          <div class="flex items-center gap-2">
            <span class="status-dot" :data-online="activeNode?.status === 'online'" />
            <span class="truncate text-[12px] font-medium text-[var(--app-text)]">
              {{ activeNode?.name ?? '节点不可用' }}
            </span>
          </div>
          <div class="mt-1 truncate pl-[15px] font-mono text-[10px] text-[var(--app-text-3)]">
            {{ activeNode?.hostname || activeNode?.group || '--' }}
          </div>
        </div>

        <p class="px-2 pb-1.5 text-[10px] font-medium uppercase tracking-[0.12em] text-[var(--app-text-3)]">节点运维</p>
        <div class="space-y-0.5">
          <RouterLink
            v-for="item in nodeNav"
            :key="item.label"
            :to="{ name: item.route, params: { nodeId } }"
            class="nav-item"
            :class="{ 'nav-item-active': route.name === item.route }"
            @click="$emit('navigate')"
          >
            <UIcon :name="item.icon" class="size-[15px] shrink-0" />
            <span>{{ item.label }}</span>
          </RouterLink>
        </div>

        <div class="my-3 h-px bg-[var(--app-line)]" />
        <RouterLink to="/" class="nav-item" @click="$emit('navigate')">
          <UIcon name="i-lucide-arrow-left" class="size-[15px] shrink-0" />
          <span>返回全局</span>
        </RouterLink>
      </template>

      <template v-else>
        <p class="px-2 pb-1.5 text-[10px] font-medium uppercase tracking-[0.12em] text-[var(--app-text-3)]">全局</p>
        <div class="space-y-0.5">
          <RouterLink
            v-for="item in visibleGlobalNav"
            :key="item.label"
            :to="{ name: item.route }"
            class="nav-item"
            :class="{ 'nav-item-active': route.name === item.route }"
            @click="$emit('navigate')"
          >
            <UIcon :name="item.icon" class="size-[15px] shrink-0" />
            <span>{{ item.label }}</span>
          </RouterLink>
        </div>
      </template>
    </nav>

    <div class="flex h-10 shrink-0 items-center justify-between border-t border-[var(--app-line)] px-4">
      <span class="flex items-center gap-1.5 text-[11px] text-[var(--app-text-3)]">
        <span class="status-dot" :data-online="nodesStore.realtimeConnected" />
        {{ nodesStore.realtimeConnected ? '实时连接' : '正在重连' }}
      </span>
      <span class="font-mono text-[10px] text-[var(--app-text-3)]">v0.1.0</span>
    </div>
  </aside>
</template>

<style scoped>
.nav-item {
  display: flex;
  width: 100%;
  height: 32px;
  align-items: center;
  gap: 8px;
  padding: 0 8px;
  border-radius: 4px;
  color: var(--app-text-2);
  font-size: 12.5px;
  line-height: 1;
  text-align: left;
  transition: background-color 150ms ease-out, color 150ms ease-out;
}

.nav-item:hover {
  background: var(--app-panel-2);
  color: var(--app-text);
}

.nav-item:focus-visible {
  outline: none;
  box-shadow: inset 0 0 0 1px var(--app-accent);
}

.nav-item-active {
  background: var(--app-accent-soft);
  color: var(--app-accent);
  font-weight: 500;
}

.nav-item-active:hover {
  background: var(--app-accent-soft);
  color: var(--app-accent);
}
</style>
