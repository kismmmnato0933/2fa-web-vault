import { createApp } from 'vue'
import { createRouter, createWebHistory } from 'vue-router'
import App from './App.vue'
import Vault from './Vault.vue'
import Tools from './Tools.vue'
import Admin from './Admin.vue'
import Security from './Security.vue'
import './style.css'
const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/vault/:section(accounts|2fa)', component: Vault },
    { path: '/tools/:section(password|2fa)', component: Tools },
    { path: '/settings/security', component: Security },
    { path: '/admin', component: Admin },
    { path: '/:auth(login|register|recover)', component: Tools },
    { path: '/:pathMatch(.*)*', redirect: '/tools/2fa' },
  ],
})
createApp(App).use(router).mount('#app')
