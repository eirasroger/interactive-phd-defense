import '@/styles/base.css';
import '@/styles/stage.css';

import gsap from 'gsap';
import { manifest } from '@/assets/manifest';
import { createLoadingScreen } from '@/components/LoadingScreen';
import { createProgressIndicator } from '@/components/ProgressIndicator';
import {
  createContextNotice,
  createDiagnosticsOverlay,
} from '@/components/SystemOverlays';
import { createTouchControls } from '@/components/TouchControls';
import { qualityTier, supportsWebGL, videoBackdrop } from '@/engine/env';
import { scenes } from '@/scenes';

type DeviceLogger = (event: string, detail?: Record<string, unknown>) => void;
let logDevice: DeviceLogger = () => undefined;

if (import.meta.env.DEV) {
  Object.assign(window as unknown as Record<string, unknown>, { __gsap: gsap });
}

if (import.meta.env.DEV || import.meta.env.VITE_DEVICE_LOG === '1') {
  const deviceLog = await import('@/engine/diagnostics/DeviceLog');
  deviceLog.bindDeviceLog();
  logDevice = deviceLog.logDevice;
  logDevice('tier', { tier: qualityTier, videoBackdrop });
}

const viewport = document.querySelector<HTMLElement>('#viewport');
const stage = document.querySelector<HTMLElement>('#stage');
const canvasLayer = document.querySelector<HTMLElement>('#canvas-layer');
const overlayLayer = document.querySelector<HTMLElement>('#overlay-layer');

if (!viewport || !stage || !canvasLayer || !overlayLayer) {
  throw new Error('Stage markup is missing #viewport, #stage, #canvas-layer or #overlay-layer.');
}

document.documentElement.dataset['quality'] = qualityTier;

const progress = createProgressIndicator();
const loading = createLoadingScreen();
const diagnostics = createDiagnosticsOverlay();
const contextNotice = createContextNotice();

// Added to the stage so the UI scales and letterboxes with the slide.
stage.append(progress.element, diagnostics.element, contextNotice.element);

const touch = createTouchControls({
  next: () => engine.next(),
  previous: () => engine.previous(),
});

// Added to the viewport so it stays readable when the stage is scaled down.
viewport.append(touch.element);

if (!supportsWebGL) {
  // Degrade quietly: text scenes still work without WebGL.
  document.documentElement.dataset['webgl'] = 'unavailable';
}

// Phones never download the 3D world: they play it as video.
const Presentation = videoBackdrop
  ? (await import('@/engine/video/VideoEngine')).VideoEngine
  : (await import('@/engine/Engine')).Engine;

const engine = new Presentation({
  container: canvasLayer,
  overlay: overlayLayer,
  scenes,
  manifest,
  onState: (state) => {
    logDevice('scene', { id: state.definition.id, beat: state.beat });
    progress.update(state);
    touch.update(state);
  },
  onLoadingChange: (isLoading, value, phase) => {
    if (!isLoading || value === 0) logDevice('loading', { isLoading, value });
    loading.set(isLoading, value, phase);
    if (!isLoading) touch.ready();
  },
  onDiagnostics: (fps, visible) => diagnostics.set(fps, visible),
  onContextLost: (lost) => {
    logDevice('context', { lost });
    contextNotice.set(lost);
  },
});

engine.start();

if (import.meta.env.DEV) {
  // Dev-only handles. `__engine` exposes the engine for inspection. `__time`
  // scales GSAP's global timeline to slow transitions down for review. The
  // render loop runs on GSAP's ticker, so frame rate is unaffected.
  (globalThis as { __engine?: unknown }).__engine = engine;
  (globalThis as { __time?: (scale: number) => void }).__time = (scale: number) => {
    gsap.globalTimeline.timeScale(scale);
  };
}
