<script setup lang="ts">
import {
  DATABASE_ENGINE_LABELS,
  type DatabaseBackup,
  type DatabaseInfo,
  type DatabaseInstanceView,
  type DatabaseUser,
} from '@xekipanel/protocol';
import { computed, ref, watch } from 'vue';
import { api } from '@/api';
import { formatBytes, formatDateTime } from '@/utils/format';

type TabId = 'databases' | 'users' | 'backups';

const props = defineProps<{ open: boolean; nodeId: string; instance: DatabaseInstanceView | null }>();
const emit = defineEmits<{ 'update:open': [value: boolean] }>();

const isOpen = computed({
  get: () => props.open,
  set: (value: boolean) => emit('update:open', value),
});
const instance = computed(() => props.instance);
const supportsSql = computed(() => instance.value !== null && instance.value.engine !== 'redis');

const tab = ref<TabId>('databases');
const pageError = ref('');
const notice = ref('');

const testing = ref(false);
const testResult = ref<{ version: string; info?: Record<string, string> } | null>(null);
const testError = ref('');

const databases = ref<DatabaseInfo[]>([]);
const databasesLoading = ref(false);
const databasesError = ref('');
const newDatabaseName = ref('');
const creatingDatabase = ref(false);
const confirmDropDatabase = ref<string | null>(null);

const users = ref<DatabaseUser[]>([]);
const usersLoading = ref(false);
const usersError = ref('');
const newUsername = ref('');
const newPassword = ref('');
const newHost = ref('');
const newUserDatabase = ref('');
const creatingUser = ref(false);
const passwordTarget = ref<DatabaseUser | null>(null);
const passwordValue = ref('');
const savingPassword = ref(false);
const confirmDropUser = ref<DatabaseUser | null>(null);

const backups = ref<DatabaseBackup[]>([]);
const backupsLoading = ref(false);
const backupsError = ref('');
const backupDatabase = ref('');
const creatingBackup = ref(false);
const downloadingName = ref<string | null>(null);
const confirmDeleteBackup = ref<string | null>(null);

let loadSeq = 0;

const hostHint = computed(() => (instance.value?.engine === 'postgres' ? '' : '%'));
const canCreateUser = computed(
  () =>
    !creatingUser.value &&
    /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(newUsername.value.trim()) &&
    newPassword.value.length >= 6 &&
    newUserDatabase.value.length > 0,
);

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function resetState() {
  tab.value = 'databases';
  pageError.value = '';
  notice.value = '';
  testResult.value = null;
  testError.value = '';
  databases.value = [];
  databasesError.value = '';
  newDatabaseName.value = '';
  confirmDropDatabase.value = null;
  users.value = [];
  usersError.value = '';
  newUsername.value = '';
  newPassword.value = '';
  newHost.value = '';
  newUserDatabase.value = '';
  passwordTarget.value = null;
  passwordValue.value = '';
  confirmDropUser.value = null;
  backups.value = [];
  backupsError.value = '';
  backupDatabase.value = '';
  confirmDeleteBackup.value = null;
}

async function testConnection() {
  const current = instance.value;
  if (!current || testing.value) return;
  testing.value = true;
  testError.value = '';
  testResult.value = null;
  try {
    const result = await api.testDatabaseInstance(current.id);
    testResult.value = { version: result.version, info: result.info };
  } catch (error) {
    testError.value = errorText(error, '数据库连接失败');
  } finally {
    testing.value = false;
  }
}

async function loadDatabases() {
  const current = instance.value;
  if (!current) return;
  const seq = ++loadSeq;
  databasesLoading.value = true;
  databasesError.value = '';
  try {
    const result = await api.listInstanceDatabases(current.id);
    if (seq !== loadSeq) return;
    databases.value = result.items;
    if (!newUserDatabase.value && result.items.length > 0) newUserDatabase.value = result.items[0]?.name ?? '';
    if (!backupDatabase.value && result.items.length > 0) backupDatabase.value = result.items[0]?.name ?? '';
  } catch (error) {
    if (seq !== loadSeq) return;
    databasesError.value = errorText(error, '数据库列表加载失败');
  } finally {
    if (seq === loadSeq) databasesLoading.value = false;
  }
}

async function loadUsers() {
  const current = instance.value;
  if (!current) return;
  const seq = ++loadSeq;
  usersLoading.value = true;
  usersError.value = '';
  try {
    const result = await api.listInstanceUsers(current.id);
    if (seq !== loadSeq) return;
    users.value = result.items;
  } catch (error) {
    if (seq !== loadSeq) return;
    usersError.value = errorText(error, '用户列表加载失败');
  } finally {
    if (seq === loadSeq) usersLoading.value = false;
  }
}

async function loadBackups() {
  const current = instance.value;
  if (!current) return;
  const seq = ++loadSeq;
  backupsLoading.value = true;
  backupsError.value = '';
  try {
    const result = await api.listDatabaseBackups(current.id);
    if (seq !== loadSeq) return;
    backups.value = result.items;
  } catch (error) {
    if (seq !== loadSeq) return;
    backupsError.value = errorText(error, '备份列表加载失败');
  } finally {
    if (seq === loadSeq) backupsLoading.value = false;
  }
}

function switchTab(next: TabId) {
  if (tab.value === next) return;
  tab.value = next;
  pageError.value = '';
  if (next === 'databases') void loadDatabases();
  else if (next === 'users') {
    if (databases.value.length === 0) void loadDatabases();
    void loadUsers();
  } else {
    if (databases.value.length === 0) void loadDatabases();
    void loadBackups();
  }
}

watch(
  () => [props.open, props.instance?.id] as const,
  () => {
    if (!props.open || !props.instance) return;
    resetState();
    if (props.instance.engine !== 'redis') {
      void loadDatabases();
    }
  },
);

async function createDatabase() {
  const current = instance.value;
  const name = newDatabaseName.value.trim();
  if (!current || !name || creatingDatabase.value) return;
  pageError.value = '';
  creatingDatabase.value = true;
  try {
    await api.createInstanceDatabase(current.id, name);
    newDatabaseName.value = '';
    await loadDatabases();
  } catch (error) {
    pageError.value = errorText(error, '创建数据库失败');
  } finally {
    creatingDatabase.value = false;
  }
}

async function dropDatabase(name: string) {
  const current = instance.value;
  if (!current) return;
  pageError.value = '';
  try {
    await api.dropInstanceDatabase(current.id, name);
    confirmDropDatabase.value = null;
    if (newUserDatabase.value === name) newUserDatabase.value = '';
    if (backupDatabase.value === name) backupDatabase.value = '';
    await loadDatabases();
  } catch (error) {
    pageError.value = errorText(error, '删除数据库失败');
  }
}

async function createUser() {
  const current = instance.value;
  if (!current || !canCreateUser.value) return;
  pageError.value = '';
  notice.value = '';
  creatingUser.value = true;
  try {
    await api.createInstanceUser(current.id, {
      username: newUsername.value.trim(),
      password: newPassword.value,
      host: current.engine === 'postgres' ? '' : newHost.value.trim() || '%',
      database: newUserDatabase.value,
    });
    newUsername.value = '';
    newPassword.value = '';
    newHost.value = '';
    notice.value = '用户已创建';
    await loadUsers();
  } catch (error) {
    pageError.value = errorText(error, '创建用户失败');
  } finally {
    creatingUser.value = false;
  }
}

function startChangePassword(user: DatabaseUser) {
  passwordTarget.value = user;
  passwordValue.value = '';
  pageError.value = '';
}

async function savePassword() {
  const current = instance.value;
  const target = passwordTarget.value;
  if (!current || !target || passwordValue.value.length < 6 || savingPassword.value) return;
  pageError.value = '';
  savingPassword.value = true;
  try {
    await api.setInstanceUserPassword(current.id, {
      username: target.username,
      host: target.host,
      password: passwordValue.value,
    });
    passwordTarget.value = null;
    passwordValue.value = '';
    notice.value = '密码已更新';
  } catch (error) {
    pageError.value = errorText(error, '修改密码失败');
  } finally {
    savingPassword.value = false;
  }
}

async function dropUser(user: DatabaseUser) {
  const current = instance.value;
  if (!current) return;
  pageError.value = '';
  try {
    await api.dropInstanceUser(current.id, { username: user.username, host: user.host });
    confirmDropUser.value = null;
    await loadUsers();
  } catch (error) {
    pageError.value = errorText(error, '删除用户失败');
  }
}

async function createBackup() {
  const current = instance.value;
  if (!current || !backupDatabase.value || creatingBackup.value) return;
  pageError.value = '';
  creatingBackup.value = true;
  try {
    await api.createDatabaseBackup(current.id, backupDatabase.value);
    await loadBackups();
  } catch (error) {
    pageError.value = errorText(error, '创建备份失败');
  } finally {
    creatingBackup.value = false;
  }
}

async function downloadBackup(backup: DatabaseBackup) {
  const current = instance.value;
  if (!current || downloadingName.value) return;
  pageError.value = '';
  downloadingName.value = backup.name;
  try {
    const ticket = await api.createDatabaseBackupTicket(current.id, backup.name);
    const anchor = document.createElement('a');
    anchor.href = ticket.url;
    anchor.rel = 'noopener';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } catch (error) {
    pageError.value = errorText(error, '获取下载地址失败');
  } finally {
    downloadingName.value = null;
  }
}

async function deleteBackup(name: string) {
  const current = instance.value;
  if (!current) return;
  pageError.value = '';
  try {
    await api.deleteDatabaseBackup(current.id, name);
    confirmDeleteBackup.value = null;
    await loadBackups();
  } catch (error) {
    pageError.value = errorText(error, '删除备份失败');
  }
}
</script>

<template>
  <UModal
    v-model:open="isOpen"
    :ui="{
      content: 'flex max-h-[90vh] w-[96vw] max-w-[880px] flex-col overflow-hidden p-0',
      header: 'p-0',
      body: 'min-h-0 flex-1 overflow-y-auto p-0',
      footer: 'border-t border-[var(--app-line)] px-4 py-3',
    }"
  >
    <template #header="{ close }">
      <div class="flex w-full items-center justify-between border-b border-[var(--app-line)] py-3 pl-4 pr-2">
        <div class="flex min-w-0 items-center gap-2">
          <h2 class="truncate text-[14px] font-semibold text-[var(--app-text)]">{{ instance?.name ?? '数据库管理' }}</h2>
          <span v-if="instance" class="chip shrink-0">{{ DATABASE_ENGINE_LABELS[instance.engine] }}</span>
          <span v-if="instance" class="hidden truncate font-mono text-[10.5px] text-[var(--app-text-3)] sm:inline">
            {{ instance.kind === 'docker' ? instance.containerName : `${instance.host}:${instance.port}` }}
          </span>
        </div>
        <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-x" aria-label="关闭" @click="close" />
      </div>
    </template>

    <template #body>
      <div
        v-motion
        :initial="{ opacity: 0, y: 4 }"
        :enter="{ opacity: 1, y: 0, transition: { duration: 180, ease: 'easeOut' } }"
        class="space-y-3.5 px-4 py-4"
      >
        <template v-if="instance">
          <div class="flex flex-wrap items-center gap-2">
            <UButton color="neutral" variant="outline" size="xs" icon="i-lucide-plug-zap" :loading="testing" @click="testConnection">测试连接</UButton>
            <span v-if="testResult" class="font-mono text-[11px] text-[var(--app-accent)]">已连接 · {{ testResult.version }}</span>
            <span v-else-if="testError" class="min-w-0 flex-1 truncate font-mono text-[11px] text-[var(--app-danger)]" :title="testError">{{ testError }}</span>
            <span v-else class="font-mono text-[10.5px] text-[var(--app-text-3)]">{{ instance.username || '无默认用户' }} @ {{ instance.host }}:{{ instance.port }}</span>
          </div>

          <p v-if="pageError" class="flex items-start justify-between gap-3 break-words rounded-[4px] border border-[var(--app-line)] bg-[var(--app-danger-soft)] px-3 py-2 font-mono text-[11px] leading-relaxed text-[var(--app-danger)]">
            <span class="whitespace-pre-wrap">{{ pageError }}</span>
            <button type="button" class="shrink-0 text-[var(--app-text-3)] hover:text-[var(--app-text)]" @click="pageError = ''">关闭</button>
          </p>
          <p v-if="notice" class="rounded-[4px] border border-[var(--app-line)] bg-[var(--app-panel-2)] px-3 py-2 text-[11.5px] text-[var(--app-accent)]">{{ notice }}</p>

          <div v-if="supportsSql">
            <div class="segmented">
              <button type="button" :data-active="tab === 'databases'" @click="switchTab('databases')">数据库</button>
              <button type="button" :data-active="tab === 'users'" @click="switchTab('users')">用户</button>
              <button type="button" :data-active="tab === 'backups'" @click="switchTab('backups')">备份</button>
            </div>
          </div>

          <template v-if="!supportsSql">
            <div class="flex flex-col items-center justify-center gap-2 rounded-[6px] border border-[var(--app-line)] bg-[var(--app-panel-2)] py-10">
              <UIcon name="i-lucide-database" class="size-5 text-[var(--app-text-3)]" />
              <p class="text-[12.5px] text-[var(--app-text-2)]">Redis 仅支持连接测试</p>
            </div>
          </template>

          <template v-else-if="tab === 'databases'">
            <div class="flex flex-wrap items-center gap-2">
              <input
                v-model="newDatabaseName"
                class="field-input max-w-[220px] font-mono text-[12px]"
                placeholder="新数据库名"
                spellcheck="false"
                @keydown.enter="createDatabase"
              />
              <UButton color="primary" size="sm" icon="i-lucide-plus" :loading="creatingDatabase" :disabled="!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(newDatabaseName.trim())" @click="createDatabase">
                创建数据库
              </UButton>
              <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-refresh-cw" :loading="databasesLoading" aria-label="刷新数据库" @click="loadDatabases" />
            </div>
            <div v-if="databasesLoading && databases.length === 0" class="py-10 text-center text-[12px] text-[var(--app-text-3)]">加载中</div>
            <div v-else-if="databasesError && databases.length === 0" class="flex flex-col items-center gap-2 py-10">
              <p class="max-w-[420px] text-center text-[12px] text-[var(--app-text-2)]">{{ databasesError }}</p>
              <UButton color="neutral" variant="outline" size="xs" @click="loadDatabases">重试</UButton>
            </div>
            <div v-else-if="databases.length === 0" class="py-10 text-center text-[12px] text-[var(--app-text-3)]">暂无数据库</div>
            <div v-else class="overflow-hidden rounded-[4px] border border-[var(--app-line)]">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>名称</th>
                    <th>占用</th>
                    <th class="w-[150px] text-right">操作</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="item in databases" :key="item.name">
                    <td class="font-mono text-[11.5px] text-[var(--app-text)]">{{ item.name }}</td>
                    <td class="font-mono text-[11px] text-[var(--app-text-3)]">{{ item.sizeBytes === null ? '--' : formatBytes(item.sizeBytes) }}</td>
                    <td>
                      <div class="flex items-center justify-end gap-1.5">
                        <template v-if="confirmDropDatabase === item.name">
                          <UButton color="error" size="xs" :disabled="['mysql', 'information_schema', 'performance_schema', 'sys', 'postgres', 'template0', 'template1'].includes(item.name)" @click="dropDatabase(item.name)">确认删除</UButton>
                          <UButton color="neutral" variant="ghost" size="xs" @click="confirmDropDatabase = null">取消</UButton>
                        </template>
                        <UButton v-else color="neutral" variant="ghost" size="xs" icon="i-lucide-trash-2" @click="confirmDropDatabase = item.name">删除</UButton>
                      </div>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </template>

          <template v-else-if="tab === 'users'">
            <div class="grid grid-cols-1 gap-2 rounded-[6px] border border-[var(--app-line)] bg-[var(--app-panel-2)] p-3 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_120px_1fr_auto]">
              <input v-model="newUsername" class="field-input font-mono text-[12px]" placeholder="用户名" spellcheck="false" />
              <input v-model="newPassword" type="password" class="field-input font-mono text-[12px]" placeholder="密码（≥6 位）" autocomplete="new-password" />
              <input
                v-if="instance.engine !== 'postgres'"
                v-model="newHost"
                class="field-input font-mono text-[12px]"
                :placeholder="`主机 ${hostHint}`"
                spellcheck="false"
              />
              <span v-else class="hidden lg:block" />
              <select v-model="newUserDatabase" class="field-input text-[12px]">
                <option value="">{{ databases.length === 0 ? '暂无数据库' : '授权数据库' }}</option>
                <option v-for="db in databases" :key="db.name" :value="db.name">{{ db.name }}</option>
              </select>
              <UButton color="primary" size="sm" icon="i-lucide-user-plus" :loading="creatingUser" :disabled="!canCreateUser" @click="createUser">创建用户</UButton>
            </div>

            <div v-if="passwordTarget" class="flex flex-wrap items-center gap-2 rounded-[6px] border border-[var(--app-line)] bg-[var(--app-panel-2)] px-3 py-2.5">
              <span class="font-mono text-[11.5px] text-[var(--app-text-2)]">为 {{ passwordTarget.username }}{{ passwordTarget.host ? `@${passwordTarget.host}` : '' }} 设置新密码</span>
              <input v-model="passwordValue" type="password" class="field-input ml-auto max-w-[200px] font-mono text-[12px]" placeholder="新密码（≥6 位）" autocomplete="new-password" />
              <UButton color="primary" size="xs" :loading="savingPassword" :disabled="passwordValue.length < 6" @click="savePassword">保存</UButton>
              <UButton color="neutral" variant="ghost" size="xs" @click="passwordTarget = null">取消</UButton>
            </div>

            <div v-if="usersLoading && users.length === 0" class="py-10 text-center text-[12px] text-[var(--app-text-3)]">加载中</div>
            <div v-else-if="usersError && users.length === 0" class="flex flex-col items-center gap-2 py-10">
              <p class="max-w-[420px] text-center text-[12px] text-[var(--app-text-2)]">{{ usersError }}</p>
              <UButton color="neutral" variant="outline" size="xs" @click="loadUsers">重试</UButton>
            </div>
            <div v-else-if="users.length === 0" class="py-10 text-center text-[12px] text-[var(--app-text-3)]">暂无用户</div>
            <div v-else class="overflow-hidden rounded-[4px] border border-[var(--app-line)]">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>用户名</th>
                    <th>主机</th>
                    <th class="w-[220px] text-right">操作</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="user in users" :key="`${user.username}@${user.host}`">
                    <td class="font-mono text-[11.5px] text-[var(--app-text)]">{{ user.username }}</td>
                    <td class="font-mono text-[11px] text-[var(--app-text-3)]">{{ user.host || '--' }}</td>
                    <td>
                      <div class="flex items-center justify-end gap-1">
                        <template v-if="confirmDropUser && confirmDropUser.username === user.username && confirmDropUser.host === user.host">
                          <UButton color="error" size="xs" @click="dropUser(user)">确认删除</UButton>
                          <UButton color="neutral" variant="ghost" size="xs" @click="confirmDropUser = null">取消</UButton>
                        </template>
                        <template v-else>
                          <UButton color="neutral" variant="ghost" size="xs" icon="i-lucide-key-round" @click="startChangePassword(user)">改密</UButton>
                          <UButton color="neutral" variant="ghost" size="xs" icon="i-lucide-trash-2" @click="confirmDropUser = user">删除</UButton>
                        </template>
                      </div>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </template>

          <template v-else>
            <div class="flex flex-wrap items-center gap-2">
              <select v-model="backupDatabase" class="field-input max-w-[220px] text-[12px]" :disabled="creatingBackup">
                <option value="">{{ databases.length === 0 ? '暂无数据库' : '选择数据库' }}</option>
                <option v-for="db in databases" :key="db.name" :value="db.name">{{ db.name }}</option>
              </select>
              <UButton color="primary" size="sm" icon="i-lucide-database-backup" :loading="creatingBackup" :disabled="!backupDatabase" @click="createBackup">
                {{ creatingBackup ? '正在备份…' : '立即备份' }}
              </UButton>
              <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-refresh-cw" :loading="backupsLoading" aria-label="刷新备份" @click="loadBackups" />
            </div>
            <div v-if="creatingBackup" class="font-mono text-[10.5px] text-[var(--app-text-3)]">正在执行 mysqldump / pg_dump 并压缩…</div>
            <div v-if="backupsLoading && backups.length === 0" class="py-10 text-center text-[12px] text-[var(--app-text-3)]">加载中</div>
            <div v-else-if="backupsError && backups.length === 0" class="flex flex-col items-center gap-2 py-10">
              <p class="max-w-[420px] text-center text-[12px] text-[var(--app-text-2)]">{{ backupsError }}</p>
              <UButton color="neutral" variant="outline" size="xs" @click="loadBackups">重试</UButton>
            </div>
            <div v-else-if="backups.length === 0" class="py-10 text-center text-[12px] text-[var(--app-text-3)]">暂无备份</div>
            <div v-else class="overflow-hidden rounded-[4px] border border-[var(--app-line)]">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>文件</th>
                    <th>大小</th>
                    <th>时间</th>
                    <th class="w-[160px] text-right">操作</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="backup in backups" :key="backup.name">
                    <td class="font-mono text-[11px] text-[var(--app-text)]">{{ backup.name }}</td>
                    <td class="font-mono text-[11px] text-[var(--app-text-3)]">{{ formatBytes(backup.size) }}</td>
                    <td class="font-mono text-[11px] text-[var(--app-text-3)]">{{ formatDateTime(backup.createdAt) }}</td>
                    <td>
                      <div class="flex items-center justify-end gap-1">
                        <template v-if="confirmDeleteBackup === backup.name">
                          <UButton color="error" size="xs" @click="deleteBackup(backup.name)">确认删除</UButton>
                          <UButton color="neutral" variant="ghost" size="xs" @click="confirmDeleteBackup = null">取消</UButton>
                        </template>
                        <template v-else>
                          <UButton color="neutral" variant="ghost" size="xs" icon="i-lucide-download" :loading="downloadingName === backup.name" @click="downloadBackup(backup)">下载</UButton>
                          <UButton color="neutral" variant="ghost" size="xs" icon="i-lucide-trash-2" @click="confirmDeleteBackup = backup.name">删除</UButton>
                        </template>
                      </div>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </template>
        </template>
      </div>
    </template>

    <template #footer>
      <div class="flex w-full items-center justify-between gap-2">
        <span class="truncate font-mono text-[10.5px] text-[var(--app-text-3)]">{{ instance?.containerName ?? '' }}</span>
        <UButton color="neutral" variant="ghost" @click="isOpen = false">关闭</UButton>
      </div>
    </template>
  </UModal>
</template>
