import { createRouter, createWebHashHistory } from 'vue-router';
import OverviewView from './views/OverviewView.vue';

// Hash history: works from any static host / subpath (GitHub Pages) and inside Tauri.
export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', name: 'overview', component: OverviewView },
    { path: '/parameters', name: 'parameters', component: () => import('./views/ParametersView.vue') },
    { path: '/flight', name: 'flight', component: () => import('./views/FlightDataView.vue') },
    { path: '/alerts', name: 'alerts', component: () => import('./views/AlertsView.vue') },
    { path: '/voice', name: 'voice', component: () => import('./views/VoiceView.vue') },
    { path: '/joystick', name: 'joystick', component: () => import('./views/JoystickView.vue') },
    { path: '/plan', name: 'plan', component: () => import('./views/PlanView.vue') },
    { path: '/logs', name: 'logs', component: () => import('./views/LogsView.vue') },
    { path: '/firmware', name: 'firmware', component: () => import('./views/FirmwareView.vue') },
    { path: '/dronecan', name: 'dronecan', component: () => import('./views/DroneCanView.vue') },
    {
      path: '/tuning',
      component: () => import('./views/TuningView.vue'),
      children: [
        { path: '', redirect: '/tuning/initial' },
        { path: 'initial', component: () => import('./components/tuning/InitialParams.vue') },
        { path: 'basic', component: () => import('./components/tuning/BasicTuning.vue') },
        { path: 'extended', component: () => import('./components/tuning/ExtendedTuning.vue') },
      ],
    },
    {
      path: '/setup',
      component: () => import('./views/SetupView.vue'),
      children: [
        { path: '', redirect: '/setup/frame' },
        { path: 'frame', component: () => import('./views/setup/FrameSetup.vue') },
        { path: 'accel', component: () => import('./views/setup/AccelSetup.vue') },
        { path: 'compass', component: () => import('./views/setup/CompassSetup.vue') },
        { path: 'radio', component: () => import('./views/setup/RadioSetup.vue') },
        { path: 'servo', component: () => import('./views/setup/ServoSetup.vue') },
        { path: 'modes', component: () => import('./views/setup/ModesSetup.vue') },
        { path: 'failsafe', component: () => import('./views/setup/FailsafeSetup.vue') },
        { path: 'battery', component: () => import('./views/setup/BatterySetup.vue') },
        { path: 'serial', component: () => import('./views/setup/SerialSetup.vue') },
        { path: 'rangefinder', component: () => import('./views/setup/RangefinderSetup.vue') },
        { path: 'airspeed', component: () => import('./views/setup/AirspeedSetup.vue') },
        { path: 'flow', component: () => import('./views/setup/FlowSetup.vue') },
        { path: 'esc', component: () => import('./views/setup/EscSetup.vue') },
        { path: 'motors', component: () => import('./views/setup/MotorsSetup.vue') },
      ],
    },
  ],
});
