<script setup lang="ts">
import type { TotpSetupResult } from '@xekipanel/protocol';
import { computed, nextTick, ref, watch } from 'vue';
import { api } from '@/api';
import { useAuthStore } from '@/stores/auth';

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ 'update:open': [value: boolean] }>();

const auth = useAuthStore();
const setup = ref<TotpSetupResult | null>(null);
const code = ref('');
const loading = ref(false);
const error = ref('');
const copied = ref(false);
const codeInput = ref<HTMLInputElement | null>(null);

const visible = computed({
  get: () => props.open,
  set: (value: boolean) => emit('update:open', value),
});
const enabled = computed(() => auth.user?.totpEnabled === true);
const codeValid = computed(() => /^\d{6}$/.test(code.value.trim()));

function errorText(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}

watch(
  () => props.open,
  (open) => {
    if (!open) return;
    setup.value = null;
    code.value = '';
    loading.value = false;
    error.value = '';
    copied.value = false;
  },
);

async function focusCode() {
  await nextTick();
  codeInput.value?.focus();
}

async function generate() {
  if (loading.value) return;
  loading.value = true;
  error.value = '';
  copied.value = false;
  try {
    setup.value = await api.setupTotp();
    code.value = '';
    await focusCode();
  } catch (err) {
    error.value = errorText(err, '生成密钥失败');
  } finally {
    loading.value = false;
  }
}

async function enable() {
  if (loading.value) return;
  const value = code.value.trim();
  if (!codeValid.value) {
    error.value = '请输入 6 位验证码';
    return;
  }
  loading.value = true;
  error.value = '';
  try {
    const result = await api.enableTotp(value);
    auth.applyUser(result.user);
    visible.value = false;
  } catch (err) {
    error.value = errorText(err, '启用两步验证失败');
    await focusCode();
  } finally {
    loading.value = false;
  }
}

async function disable() {
  if (loading.value) return;
  const value = code.value.trim();
  if (!codeValid.value) {
    error.value = '请输入 6 位验证码';
    await focusCode();
    return;
  }
  loading.value = true;
  error.value = '';
  try {
    const result = await api.disableTotp(value);
    auth.applyUser(result.user);
    visible.value = false;
  } catch (err) {
    error.value = errorText(err, '关闭两步验证失败');
    await focusCode();
  } finally {
    loading.value = false;
  }
}

async function copySecret() {
  const secret = setup.value?.secret;
  if (!secret) return;
  try {
    await navigator.clipboard.writeText(secret);
    copied.value = true;
    window.setTimeout(() => {
      copied.value = false;
    }, 1600);
  } catch {
    error.value = '无法访问剪贴板，请手动复制密钥';
  }
}
</script>

<template>
  <UModal
    v-model:open="visible"
    :ui="{
      content: 'w-[92vw] max-w-[440px] overflow-hidden p-0',
      header: 'p-0',
      body: 'p-0',
      footer: 'border-t border-[var(--app-line)] px-4 py-3',
    }"
  >
    <template #header="{ close }">
      <div class="flex w-full items-center justify-between border-b border-[var(--app-line)] py-3 pl-4 pr-2">
        <h2 class="text-[14px] font-semibold text-[var(--app-text)]">两步验证</h2>
        <UButton color="neutral" variant="ghost" square size="sm" icon="i-lucide-x" aria-label="关闭" :disabled="loading" @click="close" />
      </div>
    </template>

    <template #body>
      <div v-if="enabled" class="space-y-3 px-4 py-4">
        <div class="flex items-center gap-2 text-[12px] text-[var(--app-text-2)]">
          <span>状态</span>
          <span class="inline-flex items-center gap-1.5 text-[var(--app-accent)]">
            <span class="size-1.5 rounded-full bg-[var(--app-accent)]" />
            已启用
          </span>
        </div>
        <label class="block">
          <span class="field-label mb-1.5 block">当前验证码</span>
          <input
            ref="codeInput"
            v-model="code"
            class="field-input text-center font-mono tracking-[0.24em]"
            type="text"
            inputmode="numeric"
            autocomplete="one-time-code"
            maxlength="6"
            placeholder="000000"
            :disabled="loading"
            @keydown.enter.prevent="disable"
          />
        </label>
        <p v-if="error" class="break-words text-[12px] leading-5 text-[var(--app-danger)]">{{ error }}</p>
      </div>

      <div v-else-if="!setup" class="flex flex-col items-center justify-center gap-3 px-4 py-8">
        <UIcon name="i-lucide-key-round" class="size-6 text-[var(--app-text-3)]" />
        <p class="text-[13px] text-[var(--app-text-2)]">尚未启用两步验证</p>
        <p v-if="error" class="break-words text-[12px] leading-5 text-[var(--app-danger)]">{{ error }}</p>
      </div>

      <div v-else class="space-y-3 px-4 py-4">
        <div class="flex justify-center">
          <img
            :src="setup.qrDataUrl"
            alt="两步验证二维码"
            class="size-[196px] rounded-[6px] border border-[var(--app-line)] bg-white p-2"
          />
        </div>
        <div>
          <span class="field-label mb-1.5 block">密钥</span>
          <div class="flex items-center gap-2 rounded-[4px] border border-[var(--app-line)] bg-[var(--app-bg)] px-2.5 py-1.5">
            <code class="min-w-0 flex-1 break-all font-mono text-[11.5px] leading-5 text-[var(--app-text)]">{{ setup.secret }}</code>
            <UButton
              color="neutral"
              variant="ghost"
              size="xs"
              :icon="copied ? 'i-lucide-check' : 'i-lucide-copy'"
              :aria-label="copied ? '已复制密钥' : '复制密钥'"
              @click="copySecret"
            >
              {{ copied ? '已复制' : '复制' }}
            </UButton>
          </div>
        </div>
        <label class="block">
          <span class="field-label mb-1.5 block">验证码</span>
          <input
            ref="codeInput"
            v-model="code"
            class="field-input text-center font-mono tracking-[0.24em]"
            type="text"
            inputmode="numeric"
            autocomplete="one-time-code"
            maxlength="6"
            placeholder="000000"
            :disabled="loading"
            @keydown.enter.prevent="enable"
          />
        </label>
        <p v-if="error" class="break-words text-[12px] leading-5 text-[var(--app-danger)]">{{ error }}</p>
      </div>
    </template>

    <template #footer>
      <div class="flex w-full items-center justify-end gap-2">
        <UButton color="neutral" variant="ghost" :disabled="loading" @click="visible = false">取消</UButton>
        <UButton
          v-if="enabled"
          color="error"
          icon="i-lucide-shield-off"
          :loading="loading"
          :disabled="!codeValid"
          @click="disable"
        >
          关闭两步验证
        </UButton>
        <UButton
          v-else-if="!setup"
          color="primary"
          icon="i-lucide-qr-code"
          :loading="loading"
          @click="generate"
        >
          生成密钥
        </UButton>
        <UButton
          v-else
          color="primary"
          icon="i-lucide-shield-check"
          :loading="loading"
          :disabled="!codeValid"
          @click="enable"
        >
          启用
        </UButton>
      </div>
    </template>
  </UModal>
</template>
