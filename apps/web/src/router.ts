import { createRouter, createWebHashHistory } from 'vue-router';
import OverviewView from './views/OverviewView.vue';

// Hash history: works from any static host / subpath (GitHub Pages) and inside Tauri.
export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', name: 'overview', component: OverviewView },
    { path: '/parameters', name: 'parameters', component: () => import('./views/ParametersView.vue') },
    { path: '/flight', name: 'flight', component: () => import('./views/FlightDataView.vue') },
  ],
});
