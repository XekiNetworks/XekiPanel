import { createRouter, createWebHistory } from 'vue-router';
import { useAuthStore } from '@/stores/auth';

declare module 'vue-router' {
  interface RouteMeta {
    public?: boolean;
    fullBleed?: boolean;
    adminOnly?: boolean;
  }
}

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    {
      path: '/login',
      name: 'login',
      component: () => import('@/views/LoginView.vue'),
      meta: { public: true },
    },
    {
      path: '/',
      component: () => import('@/layouts/AppShell.vue'),
      children: [
        {
          path: '',
          name: 'dashboard',
          component: () => import('@/views/DashboardView.vue'),
        },
        {
          path: 'certificates',
          name: 'certificates',
          component: () => import('@/views/CertificatesView.vue'),
        },
        {
          path: 'store',
          name: 'store',
          component: () => import('@/views/StoreView.vue'),
        },
        {
          path: 'nodes/:nodeId',
          redirect: (to) => ({ name: 'node-overview', params: { nodeId: to.params.nodeId } }),
        },
        {
          path: 'nodes/:nodeId/overview',
          name: 'node-overview',
          component: () => import('@/views/NodeOverviewView.vue'),
        },
        {
          path: 'nodes/:nodeId/terminal',
          name: 'node-terminal',
          component: () => import('@/views/NodeTerminalView.vue'),
          meta: { fullBleed: true },
        },
        {
          path: 'nodes/:nodeId/files',
          name: 'node-files',
          component: () => import('@/views/FileManagerView.vue'),
          meta: { fullBleed: true },
        },
        {
          path: 'nodes/:nodeId/docker',
          name: 'node-docker',
          component: () => import('@/views/DockerView.vue'),
        },
        {
          path: 'nodes/:nodeId/tasks',
          name: 'node-tasks',
          component: () => import('@/views/TasksView.vue'),
        },
        {
          path: 'nodes/:nodeId/sites',
          name: 'node-sites',
          component: () => import('@/views/SitesView.vue'),
        },
        {
          path: 'nodes/:nodeId/databases',
          name: 'node-databases',
          component: () => import('@/views/DatabasesView.vue'),
        },
        {
          path: 'nodes/:nodeId/firewall',
          name: 'node-firewall',
          component: () => import('@/views/SecurityView.vue'),
        },
        {
          path: 'nodes/:nodeId/services',
          name: 'node-services',
          component: () => import('@/views/ServicesView.vue'),
        },
        {
          path: 'nodes/:nodeId/backups',
          name: 'node-backups',
          component: () => import('@/views/BackupsView.vue'),
        },
        {
          path: 'alerts',
          name: 'alerts',
          component: () => import('@/views/AlertsView.vue'),
        },
        {
          path: 'backups',
          name: 'backups',
          component: () => import('@/views/BackupsView.vue'),
        },
        {
          path: 'batch',
          name: 'batch',
          component: () => import('@/views/BatchView.vue'),
        },
        {
          path: 'audit',
          name: 'audit',
          component: () => import('@/views/AuditView.vue'),
          meta: { adminOnly: true },
        },
        {
          path: 'settings',
          name: 'settings',
          component: () => import('@/views/SystemSettingsView.vue'),
          meta: { adminOnly: true },
        },
      ],
    },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
});

router.beforeEach(async (to) => {
  const auth = useAuthStore();
  if (!to.meta.public && !auth.token) {
    return { name: 'login', query: { redirect: to.fullPath } };
  }
  if (to.name === 'login' && auth.token) {
    return { name: 'dashboard' };
  }
  if (auth.token && !auth.user) {
    try {
      await auth.refreshMe();
    } catch {
      // The unauthorized handler clears the session; a transient error still lets the shell retry.
    }
  }
  if (to.meta.adminOnly && !auth.isAdmin) {
    return { name: 'dashboard' };
  }
  return true;
});
