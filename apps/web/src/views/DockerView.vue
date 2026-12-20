<script setup lang="ts">
import type {
  DockerComposeProject,
  DockerContainer,
  DockerContainerPort,
  DockerImage,
  DockerNetwork,
  DockerVolume,
} from '@xekipanel/protocol';
import { useIntervalFn } from '@vueuse/core';
import { computed, onMounted, reactive, ref, shallowRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '@/api';
import ComposeEditModal from '@/components/ComposeEditModal.vue';
import ContainerCreateModal from '@/components/ContainerCreateModal.vue';
import LogsModal from '@/components/LogsModal.vue';
import MetricBar from '@/components/MetricBar.vue';
import { useNodesStore } from '@/stores/nodes';
import { formatBytes, formatDateTime, formatPercent } from '@/utils/format';

type TabId = 'containers' | 'images' | 'networks' | 'volumes' | 'compose';

interface ResourceState<T> {
  items: T[];
  loading: boolean;
  error: string;
  loaded: boolean;
}

interface ConfirmState {
  title: string;
  message: string;
  detail?: string;
  label: string;
  danger?: boolean;
  run: () => Promise<void>;
}

const TABS: Array<{ id: TabId; label: string; icon: string }> = [
  { id: 'containers', label: '容器', icon: 'i-lucide-box' },
  { id: 'images', label: '镜像', icon: 'i-lucide-layers' },
  { id: 'networks', label: '网络', icon: 'i-lucide-network' },
  { id: 'volumes', label: '数据卷', icon: 'i-lucide-hard-drive' },
  { id: 'compose', label: 'Compose', icon: 'i-lucide-file-code' },
];

const route = useRoute();
const router = useRouter();
const nodesStore = useNodesStore();

const nodeId = computed(() => String(route.params.nodeId ?? ''));
const node = computed(() => nodesStore.nodeById(nodeId.value));
const online = computed(() => node.value?.status === 'online');
const canAct = computed(() => online.value && nodesStore.realtimeConnected);

const activeTab = ref<TabId>('containers');
const pageError = ref('');

const containers = reactive<ResourceState<DockerContainer>>({ items: [], loading: false, error: '', loaded: false });
const images = reactive<ResourceState<DockerImage>>({ items: [], loading: false, error: '', loaded: false });
const networks = reactive<ResourceState<DockerNetwork>>({ items: [], loading: false, error: '', loaded: false });
const volumes = reactive<ResourceState<DockerVolume>>({ items: [], loading: false, error: '', loaded: false });
const compose = reactive<ResourceState<DockerComposeProject>>({ items: [], loading: false, error: '', loaded: false });

let containersSeq = 0;
let imagesSeq = 0;
let networksSeq = 0;
let volumesSeq = 0;
let composeSeq = 0;

const busy = reactive<Record<string, string>>({});
const composeBusy = reactive<Record<string, string>>({});
const logsTarget = ref<DockerContainer | null>(null);
const createOpen = ref(false);
const composeModal = shallowRef<{ mode: 'create' | 'edit'; projectName?: string; content?: string } | null>(null);
const composeOpen = computed({
  get: () => composeModal.value !== null,
  set: (value: boolean) => {
    if (!value) composeModal.value = null;
  },
});

const confirmState = shallowRef<ConfirmState | null>(null);
const confirmBusy = ref(false);
const confirmError = ref('');
const confirmOpen = computed({
  get: () => confirmState.value !== null,
  set: (value: boolean) => {
    if (!value && !confirmBusy.value) {
      confirmState.value = null;
      confirmError.value = '';
    }
  },
});

const pullOpen = ref(false);
const pullRef = ref('');
const pulling = ref(false);
const pullError = ref('');

const resourceModal = ref<'network' | 'volume' | null>(null);
const resourceName = ref('');
const resourceDriver = ref('bridge');
const resourceInternal = ref(false);
const resourceError = ref('');
const resourceSubmitting = ref(false);
const resourceOpen = computed({
  get: () => resourceModal.value !== null,
  set: (value: boolean) => {
    if (!value && !resourceSubmitting.value) resourceModal.value = null;
  },
});
const resourceDriverOptions = computed(() =>
  resourceModal.value === 'network' ? ['bridge', 'overlay', 'macvlan', 'ipvlan'] : ['local'],
);

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

async function loadContainers(silent = false) {
  const id = nodeId.value;
  const seq = ++containersSeq;
  if (!silent) containers.loading = true;
  try {
    const result = await api.listDockerContainers(id);
    if (seq !== containersSeq || id !== nodeId.value) return;
    containers.items = result.items;
    containers.error = '';
    containers.loaded = true;
  } catch (error) {
    if (seq !== containersSeq) return;
    containers.error = errorText(error, '容器列表加载失败');
  } finally {
    if (seq === containersSeq) containers.loading = false;
  }
}

async function loadImages(silent = false) {
  const id = nodeId.value;
  const seq = ++imagesSeq;
  if (!silent) images.loading = true;
  try {
    const result = await api.listDockerImages(id);
    if (seq !== imagesSeq || id !== nodeId.value) return;
    images.items = result.items;
    images.error = '';
    images.loaded = true;
  } catch (error) {
    if (seq !== imagesSeq) return;
    images.error = errorText(error, '镜像列表加载失败');
  } finally {
    if (seq === imagesSeq) images.loading = false;
  }
}

async function loadNetworks(silent = false) {
  const id = nodeId.value;
  const seq = ++networksSeq;
  if (!silent) networks.loading = true;
  try {
    const result = await api.listDockerNetworks(id);
    if (seq !== networksSeq || id !== nodeId.value) return;
    networks.items = result.items;
    networks.error = '';
    networks.loaded = true;
  } catch (error) {
    if (seq !== networksSeq) return;
    networks.error = errorText(error, '网络列表加载失败');
  } finally {
    if (seq === networksSeq) networks.loading = false;
  }
}

async function loadVolumes(silent = false) {
  const id = nodeId.value;
  const seq = ++volumesSeq;
  if (!silent) volumes.loading = true;
  try {
    const result = await api.listDockerVolumes(id);
    if (seq !== volumesSeq || id !== nodeId.value) return;
    volumes.items = result.items;
    volumes.error = '';
    volumes.loaded = true;
  } catch (error) {
    if (seq !== volumesSeq) return;
    volumes.error = errorText(error, '数据卷列表加载失败');
  } finally {
    if (seq === volumesSeq) volumes.loading = false;
  }
}

async function loadCompose(silent = false) {
  const id = nodeId.value;
  const seq = ++composeSeq;
  if (!silent) compose.loading = true;
  try {
    const result = await api.listComposeProjects(id);
    if (seq !== composeSeq || id !== nodeId.value) return;
    compose.items = result.items;
    compose.error = '';
    compose.loaded = true;
  } catch (error) {
    if (seq !== composeSeq) return;
    compose.error = errorText(error, 'Compose 列表加载失败');
  } finally {
    if (seq === composeSeq) compose.loading = false;
  }
}

async function loadActive(silent = false) {
  switch (activeTab.value) {
    case 'containers':
      await loadContainers(silent);
      break;
    case 'images':
      await loadImages(silent);
      break;
    case 'networks':
      await loadNetworks(silent);
      break;
    case 'volumes':
      await loadVolumes(silent);
      break;
    case 'compose':
      await loadCompose(silent);
      break;
  }
}

function switchTab(tab: TabId) {
  if (activeTab.value === tab) return;
  activeTab.value = tab;
  pageError.value = '';
  if (online.value) void loadActive(false);
}

function tabCount(tab: TabId): number | null {
  switch (tab) {
    case 'containers':
      return containers.loaded ? containers.items.length : null;
    case 'images':
      return images.loaded ? images.items.length : null;
    case 'networks':
      return networks.loaded ? networks.items.length : null;
    case 'volumes':
      return volumes.loaded ? volumes.items.length : null;
    case 'compose':
      return compose.loaded ? compose.items.length : null;
  }
}

function resetState() {
  containersSeq += 1;
  imagesSeq += 1;
  networksSeq += 1;
  volumesSeq += 1;
  composeSeq += 1;
  for (const state of [containers, images, networks, volumes, compose] as Array<ResourceState<unknown>>) {
    state.items = [];
    state.loading = false;
    state.error = '';
    state.loaded = false;
  }
  for (const key of Object.keys(busy)) delete busy[key];
  for (const key of Object.keys(composeBusy)) delete composeBusy[key];
  pageError.value = '';
  logsTarget.value = null;
  createOpen.value = false;
  composeModal.value = null;
  confirmState.value = null;
  confirmError.value = '';
  pullOpen.value = false;
  pullError.value = '';
  resourceModal.value = null;
  resourceError.value = '';
}

function resetAndLoad() {
  resetState();
  if (online.value) void loadActive(false);
}

async function recheckNode() {
  try {
    await nodesStore.fetchNodes();
    if (online.value && !containers.loaded) void loadActive(false);
  } catch {
    // Realtime snapshot or a later manual retry will refresh the node status.
  }
}

function isContainerRunning(container: DockerContainer): boolean {
  return container.state === 'running';
}

function formatPorts(ports: DockerContainerPort[]): string {
  if (ports.length === 0) return '';
  return ports
    .map((port) => `${port.publicPort ? `${port.ip || '0.0.0.0'}:${port.publicPort}→` : ''}${port.privatePort}/${port.type}`)
    .join('  ');
}

function imagePrimaryTag(image: DockerImage): string {
  return image.repoTags[0] || '<none>';
}

function composeServiceSummary(project: DockerComposeProject): string {
  if (project.services.length === 0) return '无容器';
  return project.services.map((service) => `${service.name}:${service.state}`).join(' · ');
}

async function containerAction(container: DockerContainer, action: 'start' | 'stop' | 'restart') {
  if (busy[container.id] || !canAct.value) return;
  pageError.value = '';
  busy[container.id] = action;
  try {
    await api.dockerContainerAction(nodeId.value, container.id, action);
    await loadContainers(true);
  } catch (error) {
    pageError.value = errorText(error, '容器操作失败');
  } finally {
    delete busy[container.id];
  }
}

function askConfirm(state: ConfirmState) {
  confirmError.value = '';
  confirmState.value = state;
}

async function runConfirm() {
  const state = confirmState.value;
  if (!state || confirmBusy.value) return;
  confirmBusy.value = true;
  confirmError.value = '';
  try {
    await state.run();
    if (confirmState.value === state) confirmState.value = null;
  } catch (error) {
    confirmError.value = errorText(error, '操作失败');
  } finally {
    confirmBusy.value = false;
  }
}

function askRemoveContainer(container: DockerContainer) {
  askConfirm({
    title: '移除容器',
    message: `移除容器「${container.name}」？`,
    detail: container.image,
    label: '移除容器',
    danger: true,
    run: async () => {
      await api.removeDockerContainer(nodeId.value, { id: container.id, force: false });
      await loadContainers(true);
    },
  });
}

function askRecreateContainer(container: DockerContainer) {
  askConfirm({
    title: '重建容器',
    message: `按当前配置重建容器「${container.name}」？`,
    detail: '重建期间容器会短暂停止，匿名卷数据不会保留。',
    label: '重建容器',
    run: async () => {
      await api.dockerContainerAction(nodeId.value, container.id, 'recreate');
      await loadContainers(true);
    },
  });
}

function containerMenuItems(container: DockerContainer): Array<Array<Record<string, unknown>>> {
  return [
    [
      {
        label: '重建容器',
        icon: 'i-lucide-rotate-cw',
        disabled: Boolean(container.composeProject),
        onSelect: () => askRecreateContainer(container),
      },
      { label: '移除容器', icon: 'i-lucide-trash-2', onSelect: () => askRemoveContainer(container) },
    ],
  ];
}

function openLogs(container: DockerContainer) {
  logsTarget.value = container;
}

function openTerminal(container: DockerContainer) {
  void router.push({
    name: 'node-terminal',
    params: { nodeId: nodeId.value },
    query: { container: container.id, containerName: container.name },
  });
}

function onContainerCreated() {
  void loadContainers(true);
  if (networks.loaded) void loadNetworks(true);
}

function openPullModal() {
  pullRef.value = '';
  pullError.value = '';
  pullOpen.value = true;
}

async function submitPull() {
  if (pulling.value) return;
  const ref = pullRef.value.trim();
  if (!ref) {
    pullError.value = '请填写镜像名称';
    return;
  }
  pulling.value = true;
  pullError.value = '';
  try {
    await api.pullDockerImage(nodeId.value, { ref });
    pullOpen.value = false;
    await loadImages(true);
  } catch (error) {
    pullError.value = errorText(error, '拉取镜像失败');
  } finally {
    pulling.value = false;
  }
}

function askRemoveImage(image: DockerImage) {
  askConfirm({
    title: '移除镜像',
    message: `移除镜像「${imagePrimaryTag(image)}」？`,
    detail: image.id.slice(0, 19),
    label: '移除镜像',
    danger: true,
    run: async () => {
      await api.removeDockerImage(nodeId.value, { id: image.id, force: false });
      await loadImages(true);
      await loadContainers(true);
    },
  });
}

function openResourceModal(kind: 'network' | 'volume') {
  resourceModal.value = kind;
  resourceName.value = '';
  resourceDriver.value = kind === 'network' ? 'bridge' : 'local';
  resourceInternal.value = false;
  resourceError.value = '';
}

async function submitResource() {
  if (resourceSubmitting.value || !resourceModal.value) return;
  const name = resourceName.value.trim();
  if (!name) {
    resourceError.value = '请填写名称';
    return;
  }
  resourceSubmitting.value = true;
  resourceError.value = '';
  try {
    if (resourceModal.value === 'network') {
      await api.createDockerNetwork(nodeId.value, {
        name,
        driver: resourceDriver.value as 'bridge' | 'overlay' | 'macvlan' | 'ipvlan',
        internal: resourceInternal.value,
      });
      resourceModal.value = null;
      await loadNetworks(true);
    } else {
      await api.createDockerVolume(nodeId.value, { name, driver: resourceDriver.value || 'local' });
      resourceModal.value = null;
      await loadVolumes(true);
    }
  } catch (error) {
    resourceError.value = errorText(error, '创建失败');
  } finally {
    resourceSubmitting.value = false;
  }
}

function askRemoveNetwork(network: DockerNetwork) {
  askConfirm({
    title: '移除网络',
    message: `移除网络「${network.name}」？`,
    label: '移除网络',
    danger: true,
    run: async () => {
      await api.removeDockerNetwork(nodeId.value, { id: network.id });
      await loadNetworks(true);
    },
  });
}

function askRemoveVolume(volume: DockerVolume) {
  askConfirm({
    title: '移除数据卷',
    message: `移除数据卷「${volume.name}」？`,
    detail: volume.mountpoint,
    label: '移除数据卷',
    danger: true,
    run: async () => {
      await api.removeDockerVolume(nodeId.value, { name: volume.name, force: false });
      await loadVolumes(true);
    },
  });
}

function openComposeCreate() {
  composeModal.value = { mode: 'create' };
}

async function openComposeEdit(project: DockerComposeProject) {
  pageError.value = '';
  try {
    const result = await api.readCompose(nodeId.value, project.name);
    composeModal.value = { mode: 'edit', projectName: project.name, content: result.content };
  } catch (error) {
    pageError.value = errorText(error, '读取 Compose 文件失败');
  }
}

async function onComposeDone() {
  await Promise.allSettled([loadCompose(true), loadContainers(true)]);
}

async function composeUp(project: DockerComposeProject) {
  if (composeBusy[project.name] || !canAct.value) return;
  pageError.value = '';
  composeBusy[project.name] = 'up';
  try {
    await api.composeAction(nodeId.value, 'up', { name: project.name });
    await Promise.allSettled([loadCompose(true), loadContainers(true)]);
  } catch (error) {
    pageError.value = errorText(error, 'Compose 启动失败');
  } finally {
    delete composeBusy[project.name];
  }
}

async function composeStop(project: DockerComposeProject) {
  if (composeBusy[project.name] || !canAct.value) return;
  pageError.value = '';
  composeBusy[project.name] = 'stop';
  try {
    await api.composeAction(nodeId.value, 'stop', { name: project.name });
    await Promise.allSettled([loadCompose(true), loadContainers(true)]);
  } catch (error) {
    pageError.value = errorText(error, 'Compose 停止失败');
  } finally {
    delete composeBusy[project.name];
  }
}

function askComposeDown(project: DockerComposeProject) {
  askConfirm({
    title: '下线 Compose 项目',
    message: `停止并移除项目「${project.name}」的容器与网络？`,
    detail: project.configFile,
    label: '下线项目',
    danger: true,
    run: async () => {
      await api.composeAction(nodeId.value, 'down', { name: project.name });
      await Promise.allSettled([loadCompose(true), loadContainers(true)]);
    },
  });
}

useIntervalFn(
  () => {
    if (activeTab.value !== 'containers' || !online.value || document.visibilityState !== 'visible') return;
    if (document.hidden) return;
    void loadContainers(true);
  },
  3000,
);

watch(nodeId, () => resetAndLoad());

watch(online, (isOnline, wasOnline) => {
  if (isOnline && wasOnline === false) void loadActive(false);
});

onMounted(() => {
  void loadActive(false);
});
</script>

<template>
  <div class="mx-auto max-w-[1680px] px-4 py-5 sm:px-6">
    <div class="mb-3 flex flex-wrap items-center gap-2">
      <h1 class="page-title">容器</h1>
      <span class="hidden items-center gap-1.5 sm:inline-flex">
        <span class="status-dot" :data-online="online" />
        <span class="font-mono text-[11px] text-[var(--app-text-3)]">{{ node?.name ?? '--' }}</span>
      </span>
      <div class="ml-auto flex items-center gap-1.5">
        <UTooltip text="刷新">
          <UButton color="neutral" variant="outline" square icon="i-lucide-refresh-cw" :loading="activeTab === 'containers' ? containers.loading : activeTab === 'images' ? images.loading : activeTab === 'networks' ? networks.loading : activeTab === 'volumes' ? volumes.loading : compose.loading" :disabled="!online" aria-label="刷新" @click="loadActive(false)" />
        </UTooltip>
        <UButton v-if="activeTab === 'containers'" color="primary" icon="i-lucide-plus" :disabled="!canAct" @click="createOpen = true">创建容器</UButton>
        <UButton v-else-if="activeTab === 'images'" color="primary" icon="i-lucide-download" :disabled="!canAct" @click="openPullModal">拉取镜像</UButton>
        <UButton v-else-if="activeTab === 'networks'" color="primary" icon="i-lucide-plus" :disabled="!canAct" @click="openResourceModal('network')">创建网络</UButton>
        <UButton v-else-if="activeTab === 'volumes'" color="primary" icon="i-lucide-plus" :disabled="!canAct" @click="openResourceModal('volume')">创建数据卷</UButton>
        <UButton v-else color="primary" icon="i-lucide-plus" :disabled="!canAct" @click="openComposeCreate">部署 Compose</UButton>
      </div>
    </div>

    <div class="mb-4 flex flex-wrap items-center gap-2">
      <div class="segmented">
        <button
          v-for="tab in TABS"
          :key="tab.id"
          type="button"
          :data-active="activeTab === tab.id"
          @click="switchTab(tab.id)"
        >
          <UIcon :name="tab.icon" class="size-3.5" />
          {{ tab.label }}
          <span v-if="tabCount(tab.id) !== null" class="font-mono text-[10px] opacity-65">{{ tabCount(tab.id) }}</span>
        </button>
      </div>
    </div>

    <p v-if="pageError" class="mb-3 flex items-start justify-between gap-3 rounded-[4px] border border-[var(--app-line)] bg-[var(--app-panel)] px-3 py-2 text-[12px] text-[var(--app-danger)]">
      <span class="max-h-24 overflow-y-auto whitespace-pre-wrap break-words">{{ pageError }}</span>
      <button type="button" class="shrink-0 text-[var(--app-text-3)] hover:text-[var(--app-text)]" @click="pageError = ''">关闭</button>
    </p>

    <div v-if="nodesStore.loaded && !node" class="panel flex flex-col items-center justify-center gap-3 py-20">
      <UIcon name="i-lucide-server" class="size-6 text-[var(--app-text-3)]" />
      <p class="text-[13px] text-[var(--app-text-2)]">节点不存在</p>
      <UButton color="neutral" variant="outline" icon="i-lucide-arrow-left" @click="router.push({ name: 'dashboard' })">返回节点列表</UButton>
    </div>

    <div v-else-if="nodesStore.loaded && !online" class="panel flex flex-col items-center justify-center gap-3 py-20">
      <span class="status-dot" data-online="false" />
      <p class="text-[13px] text-[var(--app-text-2)]">节点离线</p>
      <UButton color="neutral" variant="outline" icon="i-lucide-refresh-cw" @click="recheckNode">重新检测</UButton>
    </div>

    <template v-else>
      <!-- Containers -->
      <div v-if="activeTab === 'containers'">
        <div v-if="containers.loaded && containers.error" class="mb-3 rounded-[4px] border border-[var(--app-line)] bg-[var(--app-panel)] px-3 py-2 text-[12px] text-[var(--app-danger)]">{{ containers.error }}</div>
        <div v-if="!containers.loaded && containers.loading" class="panel flex items-center justify-center py-20 text-[12px] text-[var(--app-text-3)]">加载中</div>
        <div v-else-if="!containers.loaded && containers.error" class="panel flex flex-col items-center justify-center gap-3 py-20">
          <UIcon name="i-lucide-circle-alert" class="size-6 text-[var(--app-text-3)]" />
          <p class="max-w-[460px] text-center text-[12.5px] text-[var(--app-text-2)]">{{ containers.error }}</p>
          <UButton color="neutral" variant="outline" @click="loadContainers(false)">重试</UButton>
        </div>
        <div v-else-if="containers.loaded && containers.items.length === 0" class="panel flex flex-col items-center justify-center gap-3 py-20">
          <UIcon name="i-lucide-box" class="size-6 text-[var(--app-text-3)]" />
          <p class="text-[13px] text-[var(--app-text-2)]">暂无容器</p>
          <UButton color="primary" icon="i-lucide-plus" :disabled="!canAct" @click="createOpen = true">创建容器</UButton>
        </div>
        <div v-else class="panel overflow-x-auto">
          <table class="data-table min-w-[940px]">
            <thead>
              <tr>
                <th>容器</th>
                <th class="w-[74px]">状态</th>
                <th class="w-[112px]">CPU</th>
                <th class="w-[158px]">内存</th>
                <th class="w-[128px]">网络 I/O</th>
                <th class="w-[164px]" />
              </tr>
            </thead>
            <tbody>
              <tr v-for="container in containers.items" :key="container.id">
                <td class="max-w-0">
                  <div class="flex items-center gap-2">
                    <span class="status-dot" :data-online="isContainerRunning(container)" />
                    <span class="truncate text-[12.5px] font-medium text-[var(--app-text)]">{{ container.name }}</span>
                    <span v-if="container.composeProject" class="chip shrink-0">{{ container.composeProject }}</span>
                  </div>
                  <p class="mt-0.5 truncate pl-[15px] font-mono text-[10.5px] text-[var(--app-text-3)]" :title="container.image">{{ container.image }}</p>
                  <p v-if="container.ports.length > 0" class="mt-0.5 truncate pl-[15px] font-mono text-[10px] text-[var(--app-text-3)]" :title="formatPorts(container.ports)">{{ formatPorts(container.ports) }}</p>
                </td>
                <td>
                  <span class="font-mono text-[10.5px]" :class="isContainerRunning(container) ? 'text-[var(--app-accent)]' : 'text-[var(--app-text-3)]'">{{ container.state }}</span>
                </td>
                <td>
                  <div class="flex items-center gap-2">
                    <span class="mono-value w-[44px] text-right text-[11px]">{{ container.stats ? formatPercent(container.stats.cpuPercent) : '--' }}</span>
                    <div class="w-[42px]"><MetricBar :value="container.stats?.cpuPercent" thin /></div>
                  </div>
                </td>
                <td>
                  <div class="flex items-center gap-2">
                    <div class="min-w-0 flex-1">
                      <p class="mono-value truncate text-[10.5px] text-[var(--app-text)]">
                        {{ container.stats ? `${formatPercent(container.stats.memoryPercent)} · ${formatBytes(container.stats.memoryUsageBytes)}` : '--' }}
                      </p>
                      <div class="mt-1"><MetricBar :value="container.stats?.memoryPercent" thin /></div>
                    </div>
                  </div>
                </td>
                <td>
                  <template v-if="container.stats">
                    <p class="mono-value text-[10px] leading-[17px]">↓ {{ formatBytes(container.stats.networkRxBytes) }}</p>
                    <p class="mono-value text-[10px] leading-[17px] text-[var(--app-text-2)]">↑ {{ formatBytes(container.stats.networkTxBytes) }}</p>
                  </template>
                  <span v-else class="mono-value text-[10.5px] text-[var(--app-text-3)]">--</span>
                </td>
                <td>
                  <div class="flex items-center justify-end gap-0.5">
                    <UTooltip v-if="!isContainerRunning(container)" text="启动">
                      <UButton color="neutral" variant="ghost" square size="xs" icon="i-lucide-play" aria-label="启动" :loading="busy[container.id] === 'start'" :disabled="Boolean(busy[container.id]) || !canAct" @click="containerAction(container, 'start')" />
                    </UTooltip>
                    <UTooltip v-if="isContainerRunning(container)" text="停止">
                      <UButton color="neutral" variant="ghost" square size="xs" icon="i-lucide-square" aria-label="停止" :loading="busy[container.id] === 'stop'" :disabled="Boolean(busy[container.id]) || !canAct" @click="containerAction(container, 'stop')" />
                    </UTooltip>
                    <UTooltip v-if="isContainerRunning(container)" text="重启">
                      <UButton color="neutral" variant="ghost" square size="xs" icon="i-lucide-rotate-cw" aria-label="重启" :loading="busy[container.id] === 'restart'" :disabled="Boolean(busy[container.id]) || !canAct" @click="containerAction(container, 'restart')" />
                    </UTooltip>
                    <UTooltip text="日志">
                      <UButton color="neutral" variant="ghost" square size="xs" icon="i-lucide-scroll-text" aria-label="日志" @click="openLogs(container)" />
                    </UTooltip>
                    <UTooltip text="终端">
                      <UButton color="neutral" variant="ghost" square size="xs" icon="i-lucide-terminal" aria-label="终端" :disabled="!isContainerRunning(container) || !canAct" @click="openTerminal(container)" />
                    </UTooltip>
                    <UDropdownMenu :items="containerMenuItems(container)" :ui="{ content: 'min-w-40' }">
                      <UButton color="neutral" variant="ghost" square size="xs" icon="i-lucide-ellipsis" aria-label="更多操作" :disabled="Boolean(busy[container.id]) || !canAct" />
                    </UDropdownMenu>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <!-- Images -->
      <div v-else-if="activeTab === 'images'">
        <div v-if="images.loaded && images.error" class="mb-3 rounded-[4px] border border-[var(--app-line)] bg-[var(--app-panel)] px-3 py-2 text-[12px] text-[var(--app-danger)]">{{ images.error }}</div>
        <div v-if="!images.loaded && images.loading" class="panel flex items-center justify-center py-20 text-[12px] text-[var(--app-text-3)]">加载中</div>
        <div v-else-if="!images.loaded && images.error" class="panel flex flex-col items-center justify-center gap-3 py-20">
          <p class="max-w-[460px] text-center text-[12.5px] text-[var(--app-text-2)]">{{ images.error }}</p>
          <UButton color="neutral" variant="outline" @click="loadImages(false)">重试</UButton>
        </div>
        <div v-else-if="images.loaded && images.items.length === 0" class="panel flex flex-col items-center justify-center gap-3 py-20">
          <UIcon name="i-lucide-layers" class="size-6 text-[var(--app-text-3)]" />
          <p class="text-[13px] text-[var(--app-text-2)]">暂无镜像</p>
          <UButton color="primary" icon="i-lucide-download" :disabled="!canAct" @click="openPullModal">拉取镜像</UButton>
        </div>
        <div v-else class="panel overflow-x-auto">
          <table class="data-table min-w-[820px]">
            <thead>
              <tr>
                <th>镜像</th>
                <th class="w-[150px]">镜像 ID</th>
                <th class="w-[92px] text-right">大小</th>
                <th class="w-[142px]">创建时间</th>
                <th class="w-[84px]" />
              </tr>
            </thead>
            <tbody>
              <tr v-for="image in images.items" :key="image.id">
                <td class="max-w-0">
                  <p class="truncate font-mono text-[11.5px] text-[var(--app-text)]" :title="image.repoTags.join(', ')">{{ imagePrimaryTag(image) }}</p>
                  <p v-if="image.repoTags.length > 1" class="truncate font-mono text-[10px] text-[var(--app-text-3)]">{{ image.repoTags.slice(1).join(', ') }}</p>
                </td>
                <td><span class="mono-value text-[10.5px] text-[var(--app-text-3)]" :title="image.id">{{ image.id.replace('sha256:', '').slice(0, 12) }}</span></td>
                <td class="text-right"><span class="mono-value text-[11px]">{{ formatBytes(image.size) }}</span></td>
                <td><span class="mono-value text-[10.5px] text-[var(--app-text-3)]">{{ formatDateTime(image.createdAt) }}</span></td>
                <td class="text-right">
                  <UButton color="error" variant="ghost" size="xs" :disabled="!canAct" @click="askRemoveImage(image)">移除</UButton>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <!-- Networks -->
      <div v-else-if="activeTab === 'networks'">
        <div v-if="networks.loaded && networks.error" class="mb-3 rounded-[4px] border border-[var(--app-line)] bg-[var(--app-panel)] px-3 py-2 text-[12px] text-[var(--app-danger)]">{{ networks.error }}</div>
        <div v-if="!networks.loaded && networks.loading" class="panel flex items-center justify-center py-20 text-[12px] text-[var(--app-text-3)]">加载中</div>
        <div v-else-if="!networks.loaded && networks.error" class="panel flex flex-col items-center justify-center gap-3 py-20">
          <p class="max-w-[460px] text-center text-[12.5px] text-[var(--app-text-2)]">{{ networks.error }}</p>
          <UButton color="neutral" variant="outline" @click="loadNetworks(false)">重试</UButton>
        </div>
        <div v-else class="panel overflow-x-auto">
          <table class="data-table min-w-[820px]">
            <thead>
              <tr>
                <th>名称</th>
                <th class="w-[150px]">网络 ID</th>
                <th class="w-[84px]">驱动</th>
                <th class="w-[72px]">范围</th>
                <th class="w-[64px] text-right">容器</th>
                <th class="w-[142px]">创建时间</th>
                <th class="w-[84px]" />
              </tr>
            </thead>
            <tbody>
              <tr v-for="network in networks.items" :key="network.id">
                <td class="max-w-0">
                  <div class="flex items-center gap-2">
                    <span class="truncate text-[12.5px] font-medium text-[var(--app-text)]">{{ network.name }}</span>
                    <span v-if="network.internal" class="chip shrink-0">internal</span>
                  </div>
                </td>
                <td><span class="mono-value text-[10.5px] text-[var(--app-text-3)]" :title="network.id">{{ network.id.slice(0, 12) }}</span></td>
                <td><span class="font-mono text-[10.5px] text-[var(--app-text-2)]">{{ network.driver }}</span></td>
                <td><span class="font-mono text-[10.5px] text-[var(--app-text-3)]">{{ network.scope }}</span></td>
                <td class="text-right"><span class="mono-value text-[11px]">{{ network.containers }}</span></td>
                <td><span class="mono-value text-[10.5px] text-[var(--app-text-3)]">{{ formatDateTime(network.created) }}</span></td>
                <td class="text-right">
                  <UButton
                    color="error"
                    variant="ghost"
                    size="xs"
                    :disabled="!canAct || ['bridge', 'host', 'none'].includes(network.name)"
                    @click="askRemoveNetwork(network)"
                  >
                    移除
                  </UButton>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <!-- Volumes -->
      <div v-else-if="activeTab === 'volumes'">
        <div v-if="volumes.loaded && volumes.error" class="mb-3 rounded-[4px] border border-[var(--app-line)] bg-[var(--app-panel)] px-3 py-2 text-[12px] text-[var(--app-danger)]">{{ volumes.error }}</div>
        <div v-if="!volumes.loaded && volumes.loading" class="panel flex items-center justify-center py-20 text-[12px] text-[var(--app-text-3)]">加载中</div>
        <div v-else-if="!volumes.loaded && volumes.error" class="panel flex flex-col items-center justify-center gap-3 py-20">
          <p class="max-w-[460px] text-center text-[12.5px] text-[var(--app-text-2)]">{{ volumes.error }}</p>
          <UButton color="neutral" variant="outline" @click="loadVolumes(false)">重试</UButton>
        </div>
        <div v-else-if="volumes.loaded && volumes.items.length === 0" class="panel flex flex-col items-center justify-center gap-3 py-20">
          <UIcon name="i-lucide-hard-drive" class="size-6 text-[var(--app-text-3)]" />
          <p class="text-[13px] text-[var(--app-text-2)]">暂无数据卷</p>
          <UButton color="primary" icon="i-lucide-plus" :disabled="!canAct" @click="openResourceModal('volume')">创建数据卷</UButton>
        </div>
        <div v-else class="panel overflow-x-auto">
          <table class="data-table min-w-[820px]">
            <thead>
              <tr>
                <th>名称</th>
                <th class="w-[76px]">驱动</th>
                <th>挂载点</th>
                <th class="w-[142px]">创建时间</th>
                <th class="w-[84px]" />
              </tr>
            </thead>
            <tbody>
              <tr v-for="volume in volumes.items" :key="volume.name">
                <td class="max-w-0"><span class="block truncate text-[12.5px] font-medium text-[var(--app-text)]" :title="volume.name">{{ volume.name }}</span></td>
                <td><span class="font-mono text-[10.5px] text-[var(--app-text-2)]">{{ volume.driver }}</span></td>
                <td class="max-w-0"><span class="block truncate font-mono text-[10.5px] text-[var(--app-text-3)]" :title="volume.mountpoint">{{ volume.mountpoint }}</span></td>
                <td><span class="mono-value text-[10.5px] text-[var(--app-text-3)]">{{ volume.createdAt ? formatDateTime(new Date(volume.createdAt).getTime()) : '--' }}</span></td>
                <td class="text-right">
                  <UButton color="error" variant="ghost" size="xs" :disabled="!canAct" @click="askRemoveVolume(volume)">移除</UButton>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <!-- Compose -->
      <div v-else>
        <div v-if="compose.loaded && compose.error" class="mb-3 rounded-[4px] border border-[var(--app-line)] bg-[var(--app-panel)] px-3 py-2 text-[12px] text-[var(--app-danger)]">{{ compose.error }}</div>
        <div v-if="!compose.loaded && compose.loading" class="panel flex items-center justify-center py-20 text-[12px] text-[var(--app-text-3)]">加载中</div>
        <div v-else-if="!compose.loaded && compose.error" class="panel flex flex-col items-center justify-center gap-3 py-20">
          <p class="max-w-[460px] text-center text-[12.5px] text-[var(--app-text-2)]">{{ compose.error }}</p>
          <UButton color="neutral" variant="outline" @click="loadCompose(false)">重试</UButton>
        </div>
        <div v-else-if="compose.loaded && compose.items.length === 0" class="panel flex flex-col items-center justify-center gap-3 py-20">
          <UIcon name="i-lucide-file-code" class="size-6 text-[var(--app-text-3)]" />
          <p class="text-[13px] text-[var(--app-text-2)]">暂无 Compose 项目</p>
          <UButton color="primary" icon="i-lucide-plus" :disabled="!canAct" @click="openComposeCreate">部署 Compose</UButton>
        </div>
        <div v-else class="space-y-2.5">
          <article v-for="project in compose.items" :key="project.name" class="panel px-4 py-3.5">
            <div class="flex flex-wrap items-center gap-2">
              <span class="font-mono text-[13px] font-medium text-[var(--app-text)]">{{ project.name }}</span>
              <span
                class="inline-flex h-5 items-center rounded-[4px] border px-1.5 font-mono text-[10px] leading-none"
                :class="
                  project.status === 'running'
                    ? 'border-[var(--app-accent)] bg-[var(--app-accent-soft)] text-[var(--app-accent)]'
                    : project.status === 'partial'
                      ? 'border-[var(--app-warn)] text-[var(--app-warn)]'
                      : 'border-[var(--app-line)] text-[var(--app-text-3)]'
                "
              >
                {{ project.status }}
              </span>
              <span class="font-mono text-[10.5px] text-[var(--app-text-3)]">{{ project.services.length }} 个服务</span>
              <div class="ml-auto flex items-center gap-1">
                <UButton color="neutral" variant="ghost" size="xs" icon="i-lucide-pencil" :disabled="Boolean(composeBusy[project.name]) || !canAct" @click="openComposeEdit(project)">编辑</UButton>
                <UButton color="primary" variant="outline" size="xs" icon="i-lucide-play" :loading="composeBusy[project.name] === 'up'" :disabled="Boolean(composeBusy[project.name]) || !canAct" @click="composeUp(project)">
                  {{ project.status === 'stopped' ? '启动' : '更新' }}
                </UButton>
                <UButton v-if="project.status !== 'stopped'" color="neutral" variant="outline" size="xs" icon="i-lucide-square" :loading="composeBusy[project.name] === 'stop'" :disabled="Boolean(composeBusy[project.name]) || !canAct" @click="composeStop(project)">停止</UButton>
                <UButton color="error" variant="ghost" size="xs" icon="i-lucide-trash-2" :disabled="Boolean(composeBusy[project.name]) || !canAct" @click="askComposeDown(project)">下线</UButton>
              </div>
            </div>
            <p class="mt-2 truncate font-mono text-[10.5px] text-[var(--app-text-3)]" :title="project.configFile">{{ project.configFile || '--' }}</p>
            <div class="mt-2 flex flex-wrap gap-1.5">
              <span v-for="service in project.services" :key="service.containerId" class="chip" :title="service.status">
                <span class="mr-1.5 inline-block size-1.5 rounded-full" :style="{ backgroundColor: service.state === 'running' ? 'var(--app-accent)' : 'var(--app-text-3)' }" />
                {{ service.name }} · {{ service.state }}
              </span>
              <span v-if="project.services.length === 0" class="text-[11px] text-[var(--app-text-3)]">{{ composeServiceSummary(project) }}</span>
            </div>
          </article>
        </div>
      </div>
    </template>

    <ContainerCreateModal v-model:open="createOpen" :node-id="nodeId" :networks="networks.items.map((item) => item.name)" @created="onContainerCreated" />
    <ComposeEditModal
      v-model:open="composeOpen"
      :node-id="nodeId"
      :mode="composeModal?.mode ?? 'create'"
      :project-name="composeModal?.projectName"
      :initial-content="composeModal?.content"
      @done="onComposeDone"
    />
    <LogsModal
      :open="logsTarget !== null"
      :node-id="nodeId"
      :container-id="logsTarget?.id ?? ''"
      :container-name="logsTarget?.name ?? ''"
      @update:open="(value: boolean) => { if (!value) logsTarget = null; }"
    />

    <!-- Confirm dialog -->
    <UModal
      v-model:open="confirmOpen"
      :ui="{
        content: 'max-w-[460px] overflow-hidden p-0',
        header: 'p-0',
        body: 'p-0',
        footer: 'border-t border-[var(--app-line)] px-4 py-3',
      }"
    >
      <template #header="{ close }">
        <div class="flex w-full items-center justify-between border-b border-[var(--app-line)] py-3 pl-4 pr-2">
          <h2 class="text-[14px] font-semibold text-[var(--app-text)]">{{ confirmState?.title }}</h2>
          <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-x" aria-label="关闭" :disabled="confirmBusy" @click="close" />
        </div>
      </template>
      <template #body>
        <div v-if="confirmState" class="space-y-2 px-4 py-4">
          <p class="text-[12.5px] leading-6 text-[var(--app-text)]">{{ confirmState.message }}</p>
          <p v-if="confirmState.detail" class="break-all font-mono text-[10.5px] text-[var(--app-text-3)]">{{ confirmState.detail }}</p>
          <p v-if="confirmError" class="max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-[12px] text-[var(--app-danger)]">{{ confirmError }}</p>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full items-center justify-end gap-2">
          <UButton color="neutral" variant="ghost" :disabled="confirmBusy" @click="confirmOpen = false">取消</UButton>
          <UButton :color="confirmState?.danger ? 'error' : 'primary'" :loading="confirmBusy" @click="runConfirm">{{ confirmState?.label ?? '确认' }}</UButton>
        </div>
      </template>
    </UModal>

    <!-- Pull image dialog -->
    <UModal
      :open="pullOpen"
      :ui="{
        content: 'max-w-[520px] overflow-hidden p-0',
        header: 'p-0',
        body: 'p-0',
        footer: 'border-t border-[var(--app-line)] px-4 py-3',
      }"
      @update:open="(value: boolean) => { if (!pulling) pullOpen = value; }"
    >
      <template #header="{ close }">
        <div class="flex w-full items-center justify-between border-b border-[var(--app-line)] py-3 pl-4 pr-2">
          <h2 class="text-[14px] font-semibold text-[var(--app-text)]">拉取镜像</h2>
          <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-x" aria-label="关闭" :disabled="pulling" @click="close" />
        </div>
      </template>
      <template #body>
        <div class="space-y-3 px-4 py-4">
          <label class="block">
            <span class="field-label mb-1.5 block">镜像名称</span>
            <input v-model="pullRef" class="field-input font-mono text-[12px]" maxlength="512" placeholder="nginx:alpine" :disabled="pulling" @keydown.enter.prevent="submitPull" />
          </label>
          <p v-if="pulling" class="text-[11.5px] text-[var(--app-text-3)]">正在拉取，耗时取决于镜像大小与网络。</p>
          <p v-if="pullError" class="max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-[12px] text-[var(--app-danger)]">{{ pullError }}</p>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full items-center justify-end gap-2">
          <UButton color="neutral" variant="ghost" :disabled="pulling" @click="pullOpen = false">取消</UButton>
          <UButton color="primary" icon="i-lucide-download" :loading="pulling" @click="submitPull">拉取</UButton>
        </div>
      </template>
    </UModal>

    <!-- Create network / volume dialog -->
    <UModal
      v-model:open="resourceOpen"
      :ui="{
        content: 'max-w-[480px] overflow-hidden p-0',
        header: 'p-0',
        body: 'p-0',
        footer: 'border-t border-[var(--app-line)] px-4 py-3',
      }"
    >
      <template #header="{ close }">
        <div class="flex w-full items-center justify-between border-b border-[var(--app-line)] py-3 pl-4 pr-2">
          <h2 class="text-[14px] font-semibold text-[var(--app-text)]">{{ resourceModal === 'network' ? '创建网络' : '创建数据卷' }}</h2>
          <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-x" aria-label="关闭" :disabled="resourceSubmitting" @click="close" />
        </div>
      </template>
      <template #body>
        <div class="space-y-3.5 px-4 py-4">
          <label class="block">
            <span class="field-label mb-1.5 block">名称</span>
            <input v-model="resourceName" class="field-input font-mono text-[12px]" maxlength="128" :placeholder="resourceModal === 'network' ? 'app-net' : 'app-data'" :disabled="resourceSubmitting" @keydown.enter.prevent="submitResource" />
          </label>
          <label class="block">
            <span class="field-label mb-1.5 block">驱动</span>
            <select v-model="resourceDriver" class="field-input font-mono text-[12px]" :disabled="resourceSubmitting">
              <option v-for="driver in resourceDriverOptions" :key="driver" :value="driver">{{ driver }}</option>
            </select>
          </label>
          <label v-if="resourceModal === 'network'" class="flex cursor-pointer items-center gap-2 text-[12px] text-[var(--app-text-2)]">
            <input v-model="resourceInternal" type="checkbox" class="size-3.5 accent-[var(--app-accent)]" :disabled="resourceSubmitting" />
            隔离网络（无外部访问）
          </label>
          <p v-if="resourceError" class="break-words text-[12px] text-[var(--app-danger)]">{{ resourceError }}</p>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full items-center justify-end gap-2">
          <UButton color="neutral" variant="ghost" :disabled="resourceSubmitting" @click="resourceOpen = false">取消</UButton>
          <UButton color="primary" :loading="resourceSubmitting" @click="submitResource">创建</UButton>
        </div>
      </template>
    </UModal>
  </div>
</template>
