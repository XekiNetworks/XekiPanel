<script setup lang="ts">
import { nextTick, onMounted, reactive, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ApiError } from '@/api/http';
import { useTheme } from '@/composables/useTheme';
import { useAuthStore } from '@/stores/auth';

const auth = useAuthStore();
const route = useRoute();
const router = useRouter();
const { isDark, toggleTheme } = useTheme();

const form = reactive({ username: '', password: '' });
const totpRequired = ref(false);
const totp = ref('');
const loading = ref(false);
const errorMessage = ref('');
const usernameInput = ref<HTMLInputElement | null>(null);
const totpInput = ref<HTMLInputElement | null>(null);

onMounted(() => {
  usernameInput.value?.focus();
});

function cancelTotp() {
  totpRequired.value = false;
  totp.value = '';
  errorMessage.value = '';
}

async function submit() {
  if (loading.value) return;
  errorMessage.value = '';
  if (!form.username.trim() || !form.password) {
    errorMessage.value = '请输入用户名和密码';
    return;
  }
  const code = totp.value.trim();
  if (totpRequired.value && !/^\d{6}$/.test(code)) {
    errorMessage.value = '请输入 6 位验证码';
    return;
  }
  loading.value = true;
  try {
    await auth.login(form.username.trim(), form.password, totpRequired.value ? code : undefined);
    const redirect = typeof route.query.redirect === 'string' ? route.query.redirect : '/';
    await router.replace(redirect.startsWith('/') && !redirect.startsWith('//') ? redirect : '/');
  } catch (error) {
    if (error instanceof ApiError && error.code === 'totp_required' && !totpRequired.value) {
      totpRequired.value = true;
      errorMessage.value = '';
      await nextTick();
      totpInput.value?.focus();
      return;
    }
    errorMessage.value = error instanceof Error ? error.message : '登录失败';
    if (totpRequired.value) {
      await nextTick();
      totpInput.value?.focus();
    }
  } finally {
    loading.value = false;
  }
}
</script>

<template>
  <div class="relative flex min-h-screen items-center justify-center bg-[var(--app-bg)] p-5">
    <div class="absolute right-4 top-4">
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
    </div>

    <div
      v-motion
      :initial="{ opacity: 0, y: 6 }"
      :enter="{ opacity: 1, y: 0, transition: { duration: 200, ease: 'easeOut' } }"
      class="w-full max-w-[360px]"
    >
      <div class="mb-5 flex items-center gap-2.5">
        <span class="flex size-7 items-center justify-center text-[var(--app-accent)]" aria-hidden="true">
          <svg viewBox="0 0 24 24" class="size-6" fill="none">
            <rect x="2.5" y="4.5" width="19" height="3.4" rx="1.2" fill="currentColor" />
            <rect x="2.5" y="10.3" width="13" height="3.4" rx="1.2" fill="currentColor" opacity="0.66" />
            <rect x="2.5" y="16.1" width="7" height="3.4" rx="1.2" fill="currentColor" opacity="0.38" />
          </svg>
        </span>
        <span class="text-[17px] font-semibold tracking-[-0.015em] text-[var(--app-text)]">XekiPanel</span>
      </div>

      <div class="panel p-5">
        <h1 class="text-[16px] font-semibold tracking-[-0.01em] text-[var(--app-text)]">登录</h1>
        <form class="mt-4 space-y-3.5" @submit.prevent="submit">
          <label class="block">
            <span class="field-label mb-1.5 block">用户名</span>
            <input
              ref="usernameInput"
              v-model="form.username"
              class="field-input h-9"
              type="text"
              name="username"
              autocomplete="username"
              maxlength="64"
            />
          </label>
          <label class="block">
            <span class="field-label mb-1.5 block">密码</span>
            <input
              v-model="form.password"
              class="field-input h-9"
              type="password"
              name="password"
              autocomplete="current-password"
              maxlength="256"
            />
          </label>
          <label v-if="totpRequired" class="block">
            <span class="mb-1.5 flex items-center justify-between">
              <span class="field-label">两步验证码</span>
              <button
                type="button"
                class="text-[11px] text-[var(--app-accent)] transition-colors duration-150 hover:text-[var(--app-accent-strong)]"
                @click="cancelTotp"
              >
                返回
              </button>
            </span>
            <input
              ref="totpInput"
              v-model="totp"
              class="field-input h-9 text-center font-mono tracking-[0.24em]"
              type="text"
              name="totp"
              inputmode="numeric"
              autocomplete="one-time-code"
              maxlength="6"
              placeholder="000000"
            />
          </label>
          <p v-if="errorMessage" class="text-[12px] leading-5 text-[var(--app-danger)]">{{ errorMessage }}</p>
          <UButton type="submit" color="primary" block size="md" :loading="loading" class="mt-1">登录</UButton>
        </form>
      </div>
    </div>
  </div>
</template>
