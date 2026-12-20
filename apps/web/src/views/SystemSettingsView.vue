<script setup lang="ts">
import type { NodeView, UpdateUserRequest, UserRole, UserView } from '@xekipanel/protocol';
import { computed, onMounted, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';
import { api, type MetaResponse } from '@/api';
import ToggleSwitch from '@/components/ToggleSwitch.vue';
import { useAuthStore } from '@/stores/auth';
import { useNodesStore } from '@/stores/nodes';
import { formatDateTime } from '@/utils/format';

const router = useRouter();
const auth = useAuthStore();
const nodesStore = useNodesStore();

const users = ref<UserView[]>([]);
const usersLoading = ref(false);
const pageError = ref('');
const notice = ref('');
const meta = ref<MetaResponse | null>(null);

const roleOptions: Array<{ value: UserRole; label: string }> = [
  { value: 'admin', label: '管理员' },
  { value: 'operator', label: '运维' },
  { value: 'viewer', label: '只读' },
];

const userModalOpen = ref(false);
const editingUser = ref<UserView | null>(null);
const userSaving = ref(false);
const userError = ref('');
const userForm = reactive({ username: '', password: '', role: 'operator' as UserRole, resetTotp: false });

const deleteTarget = ref<UserView | null>(null);
const deleting = ref(false);
const deleteError = ref('');
const deleteOpen = computed({
  get: () => deleteTarget.value !== null,
  set: (value: boolean) => {
    if (!value && !deleting.value) deleteTarget.value = null;
  },
});

const updateTarget = ref<NodeView | null>(null);
const updatingNodeId = ref<string | null>(null);
const updateError = ref('');
const updateOpen = computed({
  get: () => updateTarget.value !== null,
  set: (value: boolean) => {
    if (!value && !updatingNodeId.value) updateTarget.value = null;
  },
});

const isSelf = computed(() => editingUser.value !== null && editingUser.value.id === auth.user?.id);

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function roleLabel(role: UserRole): string {
  if (role === 'admin') return '管理员';
  if (role === 'operator') return '运维';
  return '只读';
}

async function loadUsers(silent = false) {
  if (!silent) usersLoading.value = true;
  try {
    const result = await api.listUsers();
    users.value = result.users;
    pageError.value = '';
  } catch (error) {
    pageError.value = errorText(error, '用户列表加载失败');
  } finally {
    usersLoading.value = false;
  }
}

async function loadMeta() {
  try {
    meta.value = await api.getMeta();
  } catch {
    meta.value = null;
  }
}

async function refreshAll() {
  await Promise.all([loadUsers(false), loadMeta()]);
}

function openCreateUser() {
  editingUser.value = null;
  Object.assign(userForm, { username: '', password: '', role: 'operator', resetTotp: false });
  userError.value = '';
  userModalOpen.value = true;
}

function openEditUser(user: UserView) {
  editingUser.value = user;
  Object.assign(userForm, { username: user.username, password: '', role: user.role, resetTotp: false });
  userError.value = '';
  userModalOpen.value = true;
}

async function saveUser() {
  if (userSaving.value) return;
  userError.value = '';
  const password = userForm.password;
  if (password && (password.length < 10 || password.length > 128)) {
    userError.value = '密码长度需为 10–128 位';
    return;
  }
  userSaving.value = true;
  try {
    if (editingUser.value) {
      const input: UpdateUserRequest = {};
      if (!isSelf.value && userForm.role !== editingUser.value.role) input.role = userForm.role;
      if (password) input.password = password;
      if (editingUser.value.totpEnabled && userForm.resetTotp) input.resetTotp = true;
      if (!input.role && !input.password && !input.resetTotp) {
        userError.value = '没有修改内容';
        return;
      }
      await api.updateUser(editingUser.value.id, input);
      notice.value = `用户 ${editingUser.value.username} 已更新`;
      if (isSelf.value) await auth.refreshMe();
    } else {
      const username = userForm.username.trim();
      if (!/^[A-Za-z0-9_.-]{3,32}$/.test(username)) {
        userError.value = '用户名需为 3–32 位字母、数字、下划线、点或短横线';
        return;
      }
      if (!password) {
        userError.value = '请填写初始密码';
        return;
      }
      await api.createUser({ username, password, role: userForm.role });
      notice.value = `用户 ${username} 已创建`;
    }
    userModalOpen.value = false;
    await loadUsers(true);
  } catch (error) {
    userError.value = errorText(error, '保存用户失败');
  } finally {
    userSaving.value = false;
  }
}

function askDeleteUser(user: UserView) {
  if (user.id === auth.user?.id) return;
  deleteError.value = '';
  deleteTarget.value = user;
}

async function confirmDeleteUser() {
  const target = deleteTarget.value;
  if (!target || deleting.value) return;
  deleting.value = true;
  deleteError.value = '';
  try {
    await api.deleteUser(target.id);
    deleteTarget.value = null;
    notice.value = `用户 ${target.username} 已删除`;
    await loadUsers(true);
  } catch (error) {
    deleteError.value = errorText(error, '删除用户失败');
  } finally {
    deleting.value = false;
  }
}

function askUpdateNode(node: NodeView) {
  if (node.status !== 'online' || updatingNodeId.value) return;
  updateError.value = '';
  updateTarget.value = node;
}

async function confirmUpdateNode() {
  const target = updateTarget.value;
  if (!target || updatingNodeId.value) return;
  updatingNodeId.value = target.id;
  updateError.value = '';
  notice.value = '';
  try {
    const result = await api.updateNodeAgent(target.id);
    updateTarget.value = null;
    notice.value = `${target.name} 已触发更新 ${result.previousVersion} → ${result.version}`;
  } catch (error) {
    updateError.value = errorText(error, '更新 Agent 失败');
  } finally {
    updatingNodeId.value = null;
  }
}

onMounted(() => {
  void refreshAll();
});
</script>

<template>
  <div class="mx-auto max-w-[1680px] px-4 py-5 sm:px-6">
    <div class="mb-4 flex flex-wrap items-center gap-2">
      <h1 class="page-title">系统设置</h1>
      <div class="ml-auto flex items-center gap-1.5">
        <UTooltip text="刷新">
          <UButton color="neutral" variant="outline" square icon="i-lucide-refresh-cw" :loading="usersLoading" aria-label="刷新" @click="refreshAll" />
        </UTooltip>
      </div>
    </div>

    <p v-if="pageError" class="mb-3 flex items-start justify-between gap-3 rounded-[4px] border border-[var(--app-line)] bg-[var(--app-panel)] px-3 py-2 text-[12px] text-[var(--app-danger)]">
      <span class="break-words">{{ pageError }}</span>
      <button type="button" class="shrink-0 text-[var(--app-text-3)] hover:text-[var(--app-text)]" @click="pageError = ''">关闭</button>
    </p>
    <p v-if="notice" class="mb-3 flex items-start justify-between gap-3 rounded-[4px] border border-[var(--app-line)] bg-[var(--app-panel)] px-3 py-2 text-[12px] text-[var(--app-accent)]">
      <span class="break-words">{{ notice }}</span>
      <button type="button" class="shrink-0 text-[var(--app-text-3)] hover:text-[var(--app-text)]" @click="notice = ''">关闭</button>
    </p>

    <section class="panel overflow-hidden">
      <div class="flex h-11 items-center gap-2 border-b border-[var(--app-line)] px-3.5">
        <h2 class="section-title">用户</h2>
        <span class="font-mono text-[10.5px] text-[var(--app-text-3)]">{{ users.length }}</span>
        <UButton class="ml-auto" color="primary" size="xs" icon="i-lucide-plus" @click="openCreateUser">新建用户</UButton>
      </div>

      <div v-if="usersLoading && users.length === 0" class="flex items-center justify-center py-20 text-[12px] text-[var(--app-text-3)]">加载中</div>
      <div v-else-if="users.length === 0" class="flex flex-col items-center justify-center gap-3 py-20">
        <UIcon name="i-lucide-users" class="size-6 text-[var(--app-text-3)]" />
        <p class="text-[13px] text-[var(--app-text-2)]">暂无用户</p>
        <UButton color="primary" icon="i-lucide-plus" @click="openCreateUser">新建用户</UButton>
      </div>
      <div v-else class="overflow-x-auto">
        <table class="data-table min-w-[760px]">
          <thead>
            <tr>
              <th>用户名</th>
              <th>角色</th>
              <th>两步验证</th>
              <th>创建时间</th>
              <th class="w-[84px] text-right">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="user in users" :key="user.id">
              <td>
                <div class="flex items-center gap-1.5">
                  <span class="text-[12.5px] font-medium text-[var(--app-text)]">{{ user.username }}</span>
                  <span v-if="user.id === auth.user?.id" class="chip">当前</span>
                </div>
              </td>
              <td><span class="chip">{{ roleLabel(user.role) }}</span></td>
              <td>
                <span class="inline-flex items-center gap-1.5 text-[11.5px]" :style="{ color: user.totpEnabled ? 'var(--app-accent)' : 'var(--app-text-3)' }">
                  <span class="size-1.5 rounded-full" :style="{ backgroundColor: user.totpEnabled ? 'var(--app-accent)' : 'var(--app-text-3)' }" />
                  {{ user.totpEnabled ? '已启用' : '未启用' }}
                </span>
              </td>
              <td class="whitespace-nowrap font-mono text-[11px] text-[var(--app-text-2)]">{{ formatDateTime(user.createdAt) }}</td>
              <td>
                <div class="flex justify-end gap-0.5">
                  <UButton
                    color="neutral"
                    variant="ghost"
                    square
                    size="xs"
                    icon="i-lucide-pencil"
                    :aria-label="`编辑用户 ${user.username}`"
                    @click="openEditUser(user)"
                  />
                  <UButton
                    color="neutral"
                    variant="ghost"
                    square
                    size="xs"
                    icon="i-lucide-trash-2"
                    :disabled="user.id === auth.user?.id"
                    :title="user.id === auth.user?.id ? '不能删除当前登录用户' : undefined"
                    :aria-label="`删除用户 ${user.username}`"
                    @click="askDeleteUser(user)"
                  />
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <section class="panel mt-4 overflow-hidden">
      <div class="flex h-11 items-center gap-2 border-b border-[var(--app-line)] px-3.5">
        <h2 class="section-title">Agent 远程更新</h2>
        <span class="font-mono text-[10.5px] text-[var(--app-text-3)]">{{ nodesStore.nodes.length }}</span>
        <span v-if="meta" class="ml-auto font-mono text-[10.5px] text-[var(--app-text-3)]">Master v{{ meta.version }}</span>
      </div>

      <div v-if="nodesStore.nodes.length === 0" class="flex flex-col items-center justify-center gap-3 py-16">
        <UIcon name="i-lucide-server" class="size-6 text-[var(--app-text-3)]" />
        <p class="text-[13px] text-[var(--app-text-2)]">暂无节点</p>
        <UButton color="neutral" variant="outline" icon="i-lucide-arrow-left" @click="router.push({ name: 'dashboard' })">前往节点总览</UButton>
      </div>
      <div v-else class="overflow-x-auto">
        <table class="data-table min-w-[680px]">
          <thead>
            <tr>
              <th>节点</th>
              <th>状态</th>
              <th>当前版本</th>
              <th class="w-[110px] text-right">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="node in nodesStore.nodes" :key="node.id">
              <td>
                <span class="block max-w-[260px] truncate text-[12.5px] font-medium text-[var(--app-text)]" :title="node.name">{{ node.name }}</span>
                <span class="block max-w-[260px] truncate font-mono text-[10.5px] text-[var(--app-text-3)]">{{ node.hostname }}</span>
              </td>
              <td>
                <span class="inline-flex items-center gap-1.5 text-[11.5px]" :style="{ color: node.status === 'online' ? 'var(--app-accent)' : 'var(--app-text-3)' }">
                  <span class="status-dot" :data-online="node.status === 'online'" />
                  {{ node.status === 'online' ? '在线' : '离线' }}
                </span>
              </td>
              <td class="whitespace-nowrap font-mono text-[11.5px] text-[var(--app-text-2)]">{{ node.agentVersion ?? '--' }}</td>
              <td>
                <div class="flex justify-end">
                  <UButton
                    color="neutral"
                    variant="outline"
                    size="xs"
                    icon="i-lucide-refresh-cw"
                    :loading="updatingNodeId === node.id"
                    :disabled="node.status !== 'online' || (updatingNodeId !== null && updatingNodeId !== node.id)"
                    @click="askUpdateNode(node)"
                  >
                    更新
                  </UButton>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <!-- User modal -->
    <UModal
      v-model:open="userModalOpen"
      :ui="{
        content: 'w-[92vw] max-w-[440px] overflow-hidden p-0',
        header: 'p-0',
        body: 'p-0',
        footer: 'border-t border-[var(--app-line)] px-4 py-3',
      }"
    >
      <template #header="{ close }">
        <div class="flex w-full items-center justify-between border-b border-[var(--app-line)] py-3 pl-4 pr-2">
          <h2 class="text-[14px] font-semibold text-[var(--app-text)]">{{ editingUser ? '编辑用户' : '新建用户' }}</h2>
          <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-x" aria-label="关闭" :disabled="userSaving" @click="close" />
        </div>
      </template>
      <template #body>
        <div class="space-y-3.5 px-4 py-4">
          <label class="block">
            <span class="field-label mb-1.5 block">用户名</span>
            <input
              v-model="userForm.username"
              class="field-input font-mono text-[12px]"
              type="text"
              maxlength="32"
              autocomplete="off"
              :disabled="userSaving || Boolean(editingUser)"
            />
          </label>
          <label class="block">
            <span class="field-label mb-1.5 block">{{ editingUser ? '重置密码' : '初始密码' }}</span>
            <input
              v-model="userForm.password"
              class="field-input"
              type="password"
              maxlength="128"
              autocomplete="new-password"
              :placeholder="editingUser ? '留空保持不变' : ''"
              :disabled="userSaving"
            />
          </label>
          <label class="block">
            <span class="field-label mb-1.5 block">角色</span>
            <select v-model="userForm.role" class="field-input text-[12px]" :disabled="userSaving || isSelf">
              <option v-for="item in roleOptions" :key="item.value" :value="item.value">{{ item.label }}</option>
            </select>
          </label>
          <div v-if="editingUser?.totpEnabled" class="flex items-center justify-between gap-2">
            <span class="text-[12px] text-[var(--app-text-2)]">重置两步验证</span>
            <ToggleSwitch v-model="userForm.resetTotp" :disabled="userSaving" label="重置两步验证" />
          </div>
          <p v-if="userError" class="break-words rounded-[4px] border border-[var(--app-line)] bg-[var(--app-danger-soft)] px-3 py-2 font-mono text-[11px] text-[var(--app-danger)]">{{ userError }}</p>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full items-center justify-end gap-2">
          <UButton color="neutral" variant="ghost" :disabled="userSaving" @click="userModalOpen = false">取消</UButton>
          <UButton color="primary" icon="i-lucide-check" :loading="userSaving" @click="saveUser">保存</UButton>
        </div>
      </template>
    </UModal>

    <!-- Delete user -->
    <UModal
      v-model:open="deleteOpen"
      :ui="{
        content: 'w-[92vw] max-w-[420px] overflow-hidden p-0',
        header: 'p-0',
        body: 'p-0',
        footer: 'border-t border-[var(--app-line)] px-4 py-3',
      }"
    >
      <template #header="{ close }">
        <div class="flex w-full items-center justify-between border-b border-[var(--app-line)] py-3 pl-4 pr-2">
          <h2 class="text-[14px] font-semibold text-[var(--app-text)]">删除用户</h2>
          <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-x" aria-label="关闭" :disabled="deleting" @click="close" />
        </div>
      </template>
      <template #body>
        <div class="space-y-2 px-4 py-4">
          <p class="break-words text-[12.5px] text-[var(--app-text-2)]">确定删除用户「{{ deleteTarget?.username }}」？</p>
          <p v-if="deleteError" class="break-words rounded-[4px] border border-[var(--app-line)] bg-[var(--app-danger-soft)] px-3 py-2 font-mono text-[11px] text-[var(--app-danger)]">{{ deleteError }}</p>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full items-center justify-end gap-2">
          <UButton color="neutral" variant="ghost" :disabled="deleting" @click="deleteOpen = false">取消</UButton>
          <UButton color="error" icon="i-lucide-trash-2" :loading="deleting" @click="confirmDeleteUser">删除</UButton>
        </div>
      </template>
    </UModal>

    <!-- Update agent confirm -->
    <UModal
      v-model:open="updateOpen"
      :ui="{
        content: 'w-[92vw] max-w-[420px] overflow-hidden p-0',
        header: 'p-0',
        body: 'p-0',
        footer: 'border-t border-[var(--app-line)] px-4 py-3',
      }"
    >
      <template #header="{ close }">
        <div class="flex w-full items-center justify-between border-b border-[var(--app-line)] py-3 pl-4 pr-2">
          <h2 class="text-[14px] font-semibold text-[var(--app-text)]">更新 Agent</h2>
          <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-x" aria-label="关闭" :disabled="updatingNodeId !== null" @click="close" />
        </div>
      </template>
      <template #body>
        <div class="space-y-2 px-4 py-4">
          <p class="break-words text-[12.5px] text-[var(--app-text-2)]">确定更新节点「{{ updateTarget?.name }}」的 Agent？</p>
          <p class="text-[11.5px] text-[var(--app-warn)]">更新期间 Agent 将短暂重启。</p>
          <p v-if="updateError" class="break-words rounded-[4px] border border-[var(--app-line)] bg-[var(--app-danger-soft)] px-3 py-2 font-mono text-[11px] text-[var(--app-danger)]">{{ updateError }}</p>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full items-center justify-end gap-2">
          <UButton color="neutral" variant="ghost" :disabled="updatingNodeId !== null" @click="updateOpen = false">取消</UButton>
          <UButton color="primary" icon="i-lucide-refresh-cw" :loading="updatingNodeId !== null" @click="confirmUpdateNode">更新</UButton>
        </div>
      </template>
    </UModal>
  </div>
</template>
