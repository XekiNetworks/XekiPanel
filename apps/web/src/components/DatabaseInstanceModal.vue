<script setup lang="ts">
import { DATABASE_DEFAULT_PORTS, type DatabaseEngine } from '@xekipanel/protocol';
import { computed, ref, watch } from 'vue';
import { api } from '@/api';

const props = defineProps<{ open: boolean; nodeId: string; mode: 'docker' | 'external' }>();
const emit = defineEmits<{ 'update:open': [value: boolean]; done: [] }>();

const isOpen = computed({
  get: () => props.open,
  set: (value: boolean) => emit('update:open', value),
});

const isDocker = computed(() => props.mode === 'docker');
const name = ref('');
const engine = ref<DatabaseEngine>('mysql');
const port = ref(3306);
const password = ref('');
const image = ref('');
const host = ref('');
const username = ref('root');
const database = ref('');
const submitting = ref(false);
const errorMessage = ref('');

const nameValid = computed(() => /^[a-z0-9][a-z0-9_-]{1,31}$/.test(name.value.trim()));
const passwordValid = computed(() =>
  isDocker.value
    ? password.value.length >= 8 && password.value.length <= 128 && /^[\x21-\x7e]+$/.test(password.value)
    : password.value.length <= 256,
);
const canSubmit = computed(() => {
  if (submitting.value || !nameValid.value || !Number.isInteger(port.value) || port.value < 1 || port.value > 65535) return false;
  if (isDocker.value) return passwordValid.value && /^[A-Za-z0-9._/:@-]*$/.test(image.value.trim());
  return host.value.trim().length > 0 && username.value.trim().length > 0 && passwordValid.value;
});

function syncEngineDefaults() {
  port.value = DATABASE_DEFAULT_PORTS[engine.value];
  username.value = engine.value === 'postgres' ? 'postgres' : engine.value === 'redis' ? '' : 'root';
}

function initialize() {
  name.value = '';
  engine.value = 'mysql';
  password.value = '';
  image.value = '';
  host.value = '';
  database.value = '';
  submitting.value = false;
  errorMessage.value = '';
  syncEngineDefaults();
}

function onEngineChange() {
  syncEngineDefaults();
  if (!isDocker.value && engine.value === 'redis') username.value = 'default';
}

watch(
  () => props.open,
  (open) => {
    if (open) initialize();
  },
);

async function submit() {
  if (!canSubmit.value) return;
  errorMessage.value = '';
  submitting.value = true;
  try {
    if (isDocker.value) {
      await api.createDockerDatabase(props.nodeId, {
        name: name.value.trim(),
        engine: engine.value,
        port: port.value,
        password: password.value,
        image: image.value.trim(),
      });
    } else {
      await api.createExternalDatabase(props.nodeId, {
        name: name.value.trim(),
        engine: engine.value,
        host: host.value.trim(),
        port: port.value,
        username: username.value.trim(),
        password: password.value,
        database: database.value.trim(),
      });
    }
    emit('done');
    isOpen.value = false;
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '创建数据库实例失败';
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <UModal
    v-model:open="isOpen"
    :ui="{
      content: 'flex max-h-[88vh] w-[94vw] max-w-[580px] flex-col overflow-hidden p-0',
      header: 'p-0',
      body: 'min-h-0 flex-1 overflow-y-auto p-0',
      footer: 'border-t border-[var(--app-line)] px-4 py-3',
    }"
  >
    <template #header="{ close }">
      <div class="flex w-full items-center justify-between border-b border-[var(--app-line)] py-3 pl-4 pr-2">
        <h2 class="text-[14px] font-semibold text-[var(--app-text)]">{{ isDocker ? '创建 Docker 数据库实例' : '接入已有数据库' }}</h2>
        <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-x" aria-label="关闭" :disabled="submitting" @click="close" />
      </div>
    </template>

    <template #body>
      <div
        v-motion
        :initial="{ opacity: 0, y: 4 }"
        :enter="{ opacity: 1, y: 0, transition: { duration: 180, ease: 'easeOut' } }"
        class="space-y-3.5 px-4 py-4"
      >
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label class="block">
            <span class="field-label mb-1.5 block">实例名</span>
            <input
              v-model="name"
              class="field-input font-mono text-[12px]"
              maxlength="32"
              placeholder="shop-db"
              :disabled="submitting"
              :class="name && !nameValid ? '!border-[var(--app-danger)]' : ''"
            />
          </label>
          <label class="block">
            <span class="field-label mb-1.5 block">引擎</span>
            <select v-model="engine" class="field-input text-[12px]" :disabled="submitting" @change="onEngineChange">
              <option value="mysql">MySQL</option>
              <option value="mariadb">MariaDB</option>
              <option value="postgres">PostgreSQL</option>
              <option value="redis">Redis</option>
            </select>
          </label>
        </div>

        <template v-if="isDocker">
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label class="block">
              <span class="field-label mb-1.5 block">宿主端口</span>
              <input v-model.number="port" type="number" min="1" max="65535" class="field-input font-mono text-[12px]" :disabled="submitting" />
            </label>
            <label class="block">
              <span class="field-label mb-1.5 block">镜像（可选）</span>
              <input v-model="image" class="field-input font-mono text-[12px]" placeholder="留空使用默认镜像" spellcheck="false" :disabled="submitting" />
            </label>
          </div>
          <label class="block">
            <span class="field-label mb-1.5 block">{{ engine === 'redis' ? '访问密码（requirepass）' : engine === 'postgres' ? 'postgres 密码' : 'root 密码' }}</span>
            <input v-model="password" type="password" class="field-input font-mono text-[12px]" autocomplete="new-password" spellcheck="false" :disabled="submitting" />
          </label>
        </template>

        <template v-else>
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_120px]">
            <label class="block">
              <span class="field-label mb-1.5 block">主机地址</span>
              <input v-model="host" class="field-input font-mono text-[12px]" placeholder="10.0.0.5" spellcheck="false" :disabled="submitting" />
            </label>
            <label class="block">
              <span class="field-label mb-1.5 block">端口</span>
              <input v-model.number="port" type="number" min="1" max="65535" class="field-input font-mono text-[12px]" :disabled="submitting" />
            </label>
          </div>
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label class="block">
              <span class="field-label mb-1.5 block">管理员用户名</span>
              <input v-model="username" class="field-input font-mono text-[12px]" spellcheck="false" :disabled="submitting" />
            </label>
            <label class="block">
              <span class="field-label mb-1.5 block">管理员密码</span>
              <input v-model="password" type="password" class="field-input font-mono text-[12px]" autocomplete="new-password" spellcheck="false" :disabled="submitting" />
            </label>
          </div>
          <label class="block">
            <span class="field-label mb-1.5 block">默认数据库（可选）</span>
            <input v-model="database" class="field-input font-mono text-[12px]" placeholder="postgres" spellcheck="false" :disabled="submitting" />
          </label>
        </template>

        <p v-if="isDocker" class="font-mono text-[10.5px] text-[var(--app-text-3)]">端口将绑定 0.0.0.0:{{ port }}，数据卷独立持久化。</p>
        <p v-if="errorMessage" class="max-h-[160px] overflow-y-auto whitespace-pre-wrap break-words rounded-[4px] border border-[var(--app-line)] bg-[var(--app-danger-soft)] px-3 py-2 font-mono text-[11px] leading-relaxed text-[var(--app-danger)]">{{ errorMessage }}</p>
      </div>
    </template>

    <template #footer>
      <div class="flex w-full items-center justify-end gap-2">
        <UButton color="neutral" variant="ghost" :disabled="submitting" @click="isOpen = false">取消</UButton>
        <UButton color="primary" :icon="isDocker ? 'i-lucide-container' : 'i-lucide-link'" :loading="submitting" :disabled="!canSubmit" @click="submit">
          {{ isDocker ? '创建并启动' : '保存连接' }}
        </UButton>
      </div>
    </template>
  </UModal>
</template>
