import type { UserView } from '@xekipanel/protocol';
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { api } from '@/api';
import { getStoredToken, storeToken } from '@/api/http';

const USER_KEY = 'xekipanel.auth.user';

function readStoredUser(): UserView | null {
  try {
    const raw = localStorage.getItem(USER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<UserView> | null;
    if (!parsed || typeof parsed.id !== 'string' || typeof parsed.username !== 'string') return null;
    if (parsed.role !== 'admin' && parsed.role !== 'operator' && parsed.role !== 'viewer') return null;
    return parsed as UserView;
  } catch {
    return null;
  }
}

function storeUser(user: UserView | null): void {
  try {
    if (user) localStorage.setItem(USER_KEY, JSON.stringify(user));
    else localStorage.removeItem(USER_KEY);
  } catch {
    // Ignore storage failures; session remains valid in memory.
  }
}

export const useAuthStore = defineStore('auth', () => {
  const token = ref<string | null>(getStoredToken());
  const user = ref<UserView | null>(readStoredUser());

  const isAuthenticated = computed(() => Boolean(token.value && user.value));
  const isAdmin = computed(() => user.value?.role === 'admin');
  const canWrite = computed(() => Boolean(user.value && user.value.role !== 'viewer'));

  function applyUser(nextUser: UserView) {
    user.value = nextUser;
    storeUser(nextUser);
  }

  function setSession(nextToken: string, nextUser: UserView) {
    token.value = nextToken;
    applyUser(nextUser);
    storeToken(nextToken);
  }

  function clearSession() {
    token.value = null;
    user.value = null;
    storeToken(null);
    storeUser(null);
  }

  async function login(username: string, password: string, totp?: string) {
    const result = await api.login({ username, password, ...(totp ? { totp } : {}) });
    setSession(result.token, result.user);
    return result.user;
  }

  async function refreshMe() {
    if (!token.value) return null;
    const result = await api.me();
    applyUser(result.user);
    return result.user;
  }

  function logout() {
    clearSession();
  }

  return { token, user, isAuthenticated, isAdmin, canWrite, applyUser, setSession, clearSession, login, refreshMe, logout };
});
