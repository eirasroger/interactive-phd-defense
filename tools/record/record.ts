/*
 * Renders the deck's 3D world frame by frame and streams it to the recorder
 * plugin. Time is virtual: `Date.now` and `requestAnimationFrame` are replaced
 * before GSAP loads, so every frame is exactly 1/fps apart however long it
 * takes to render.
 *
 * Forward pass: the opening hold, then for each scene its arrival travel and
 * hold. Backward pass: each scene's return travel from the scene after it.
 */
import type { WebGLRenderer } from 'three';
import type { SceneState } from '@/engine/scene/SceneDirector';

const params = new URLSearchParams(location.search);
const FPS = Number(params.get('fps') ?? 60);
const SCALE = Number(params.get('scale') ?? 1);
/** Loop length, and the overlap blended at the loop seam. */
const HOLD = Number(params.get('hold') ?? 8);
const OVERLAP = Number(params.get('overlap') ?? 2);
/** Settled frames after a return travel, for the crossfade into the hold. */
const TAIL = Number(params.get('tail') ?? 1);
const LIMIT = Number(params.get('limit') ?? Infinity);
/*
 * One scene per page load: a long session eventually hangs the page in
 * `readPixels`, so each load records one clip set and reloads for the next.
 */
const PASS = params.get('pass') === 'backward' ? 'backward' : 'forward';
const FROM = Number(params.get('from') ?? (PASS === 'forward' ? 1 : -1));
/** The backward pass stops after this scene. */
const UNTIL = Number(params.get('until') ?? 0);
const MAX_TRAVEL_SECONDS = 30;

let now = Date.now();
Date.now = () => now;
const pending = new Map<number, FrameRequestCallback>();
let nextFrameId = 1;
window.requestAnimationFrame = (callback) => {
  pending.set(nextFrameId, callback);
  return nextFrameId++;
};
window.cancelAnimationFrame = (id) => {
  pending.delete(id);
};
Object.defineProperty(window, 'devicePixelRatio', { get: () => SCALE });

function advance(): void {
  now += 1000 / FPS;
  const due = [...pending.values()];
  pending.clear();
  for (const callback of due) callback(now);
}

/** Yields a task without timers, which background tabs throttle. */
function yieldTask(): Promise<void> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => resolve();
    channel.port2.postMessage(null);
  });
}

const status = document.querySelector('#status') as HTMLElement;
const say = (text: string): void => {
  status.textContent = text;
};

async function post(path: string, query: Record<string, string | number> = {}, body?: BodyInit): Promise<void> {
  const search = new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)]));
  const response = await fetch(`/__record/${path}?${search}`, { method: 'POST', body });
  if (!response.ok) throw new Error(`${path} ${query['clip'] ?? ''}: ${response.status} ${await response.text()}`);
}

const [{ default: gsap }, { quality }, { Engine }, { scenes: deck }, { manifest }] = await Promise.all([
  import('gsap'),
  import('@/config/quality'),
  import('@/engine/Engine'),
  import('@/scenes'),
  import('@/assets/manifest'),
]);

/*
 * Scenes keep their beat count but draw nothing: the world depends only on the
 * definitions, and the slides' DOM figures never finish laying out in a
 * hidden overlay.
 */
const scenes = deck.map((definition) => ({
  ...definition,
  create: () => {
    const beats = definition.create().beats;
    return { beats, enter: () => undefined, beat: () => undefined };
  },
}));

const tunable = quality as { maxPixelRatio: number; maxRenderPixels: number };
tunable.maxPixelRatio = Math.max(tunable.maxPixelRatio, SCALE);
tunable.maxRenderPixels = 1920 * 1080 * SCALE * SCALE;

await post('reset');

const opening = scenes[0];
if (!opening) throw new Error('No scenes.');
const startAt = scenes[PASS === 'forward' ? FROM - 1 : FROM + 1];
history.replaceState(null, '', `${location.pathname}${location.search}#/${(startAt ?? opening).id}`);

let state: SceneState | null = null;
let preparing = true;
const stateWaiters = new Set<() => void>();

const engine = new Engine({
  container: document.querySelector('#canvas-layer') as HTMLElement,
  overlay: document.querySelector('#overlay-layer') as HTMLElement,
  scenes,
  manifest,
  onState: (next) => {
    state = next;
    for (const waiter of stateWaiters) waiter();
  },
  onLoadingChange: (loading) => {
    if (!loading) preparing = false;
  },
  onDiagnostics: () => undefined,
  onContextLost: (lost) => {
    if (lost) say('WebGL context lost');
  },
});

const internals = engine as unknown as {
  cameraDirector: { isMoving: boolean };
  renderer: { renderer: WebGLRenderer };
};

engine.start();
while (preparing) {
  advance();
  await yieldTask();
}
for (let index = 0; index < FPS; index += 1) advance();

const gl = internals.renderer.renderer.getContext();
const width = gl.drawingBufferWidth;
const height = gl.drawingBufferHeight;
const pixels = new Uint8Array(width * height * 4);
let frames = 0;
const started = performance.now();

async function capture(): Promise<void> {
  advance();
  gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  await post('frame', {}, pixels);
  frames += 1;
  if (frames % 30 === 0) {
    const rate = frames / ((performance.now() - started) / 1000);
    say(`${state?.definition.id} frame ${frames} at ${rate.toFixed(1)} fps`);
  }
}

const open = (clip: string): Promise<void> => post('open', { clip, width, height, fps: FPS });
const close = (clip: string): Promise<void> => post('close', { clip });

function describe(target: unknown): string {
  if (target && typeof target === 'object') {
    const named = target as { name?: string; type?: string; constructor?: { name?: string } };
    return named.name || named.type || named.constructor?.name || 'object';
  }
  return typeof target;
}

/** World tweens still running or waiting to start. Scene DOM tweens do not count. */
function busy(): string[] {
  const reasons: string[] = [];
  if (internals.cameraDirector.isMoving) reasons.push('camera');
  for (const tween of gsap.globalTimeline.getChildren(true, true, false)) {
    if (tween.paused() || tween.progress() >= 1 || tween.totalDuration() > 1000) continue;
    const targets = tween.targets() as unknown[];
    if (targets.length === 0) continue;
    if (targets.some((target) => target instanceof Element || typeof target === 'function')) continue;
    reasons.push(targets.map(describe).join('+'));
  }
  return reasons;
}

/** Steps through beats like a presenter until the scene changes. */
async function go(direction: 'forward' | 'backward'): Promise<void> {
  const from = state?.index ?? -1;
  const hash = location.hash;
  for (let tries = 0; tries < 64 && location.hash === hash; tries += 1) {
    if (direction === 'forward') engine.next();
    else engine.previous();
  }
  await new Promise<void>((resolve) => {
    const check = (): void => {
      if (state && state.index !== from) {
        stateWaiters.delete(check);
        resolve();
      }
    };
    stateWaiters.add(check);
    check();
  });
}

/** Captures until the world settles. Returns the frame count and what kept it busy. */
async function travel(): Promise<{ frames: number; reasons: string[] }> {
  const seen = new Set<string>();
  let count = 0;
  do {
    await capture();
    count += 1;
    for (const reason of busy()) seen.add(reason);
  } while (busy().length > 0 && count < MAX_TRAVEL_SECONDS * FPS);
  return { frames: count, reasons: [...seen] };
}

async function captureFor(seconds: number): Promise<void> {
  for (let index = 0; index < Math.round(seconds * FPS); index += 1) await capture();
}

interface SceneRecord {
  id: string;
  arrive?: { frames: number; reasons: string[] };
  return?: { frames: number; reasons: string[] };
}

const count = Math.min(scenes.length, LIMIT);
const previous = (await (await fetch('/__record/read?clip=meta', { method: 'POST' })).json()) as {
  scenes: SceneRecord[];
} | null;
const records: SceneRecord[] = scenes
  .slice(0, count)
  .map((scene) => previous?.scenes.find((record) => record.id === scene.id) ?? { id: scene.id });
const meta = { fps: FPS, scale: SCALE, hold: HOLD, overlap: OVERLAP, tail: TAIL, scenes: records };
const saveMeta = (): Promise<void> => post('meta', { clip: 'meta' }, JSON.stringify(meta, null, 2));

function reload(pass: 'forward' | 'backward', from: number): void {
  const next = new URLSearchParams(location.search);
  next.set('pass', pass);
  next.set('from', String(from));
  location.replace(`${location.pathname}?${next}`);
}

if (PASS === 'forward') {
  if (FROM === 1) {
    await open(`hold-${opening.id}`);
    await captureFor(HOLD + OVERLAP);
    await close(`hold-${opening.id}`);
  }

  const record = records[FROM] as SceneRecord;
  await open(`arrive-${record.id}`);
  await go('forward');
  record.arrive = await travel();
  await open(`hold-${record.id}`);
  await captureFor(OVERLAP);
  await close(`arrive-${record.id}`);
  await captureFor(HOLD);
  await close(`hold-${record.id}`);
  await saveMeta();
  await post('log', {}, `forward ${record.id}: ${record.arrive.frames} travel frames (${record.arrive.reasons.join(', ')})`);

  if (FROM + 1 < count) reload('forward', FROM + 1);
  else reload('backward', count - 2);
} else {
  const record = records[FROM] as SceneRecord;
  await open(`return-${record.id}`);
  await go('backward');
  record.return = await travel();
  await captureFor(TAIL);
  await close(`return-${record.id}`);
  await saveMeta();
  await post('log', {}, `backward ${record.id}: ${record.return.frames} travel frames (${record.return.reasons.join(', ')})`);

  if (FROM > UNTIL) reload('backward', FROM - 1);
  else {
    say('done');
    await post('log', {}, 'done');
  }
}
