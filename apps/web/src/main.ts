import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import '@xterm/xterm/css/xterm.css';
import './assets/main.css';

import ui from '@nuxt/ui/vue-plugin';
import { MotionPlugin } from '@vueuse/motion';
import { createPinia } from 'pinia';
import { createApp } from 'vue';
import App from './App.vue';
import { setUnauthorizedHandler } from './api/http';
import { router } from './router';
import { useAuthStore } from './stores/auth';
import { useNodesStore } from './stores/nodes';

const app = createApp(App);
const pinia = createPinia();

app.use(pinia);
app.use(router);
app.use(ui);
app.use(MotionPlugin);

setUnauthorizedHandler(() => {
  const auth = useAuthStore(pinia);
  const nodes = useNodesStore(pinia);
  auth.clearSession();
  nodes.disconnectRealtime();
  if (router.currentRoute.value.name !== 'login') {
    void router.replace({
      name: 'login',
      query: { redirect: router.currentRoute.value.fullPath },
    });
  }
});

app.mount('#app');
