import { Group } from 'three';
import { entryEase } from '@/animations/entry';
import { TRANSITION } from '@/config/presentation';
import type { QualitySettings } from '@/config/quality';
import type { ProgressHandler } from '@/engine/assets/AssetLoader';
import type { CameraDirector } from '@/engine/camera/CameraDirector';
import type { Clock } from '@/engine/Clock';
import type { FrameHandler, NavDirection } from '@/engine/types';
import type { SceneContext, SceneDefinition, SceneInstance } from './types';

/** Milliseconds an exiting layer stays mounted so its exit transition can finish. */
const EXIT_REMOVAL_MS = 1400;

interface ActiveScene {
  readonly instance: SceneInstance;
  readonly layer: HTMLElement;
  readonly group: Group;
  readonly controller: AbortController;
  readonly disposers: Array<() => void>;
}

export interface SceneState {
  readonly index: number;
  readonly total: number;
  readonly definition: SceneDefinition;
  /** How the scene was reached. `jump` means direct navigation, so no easing. */
  readonly direction: NavDirection;
  /** Current beat index and total beat count. */
  readonly beat: number;
  readonly beats: number;
}

/** The part of `AssetLoader` scenes need: their declared assets loaded before entry. */
export interface SceneAssets {
  has(id: string): boolean;
  load(ids: readonly string[], onProgress?: ProgressHandler): Promise<void>;
  prefetch(ids: readonly string[]): void;
}

export interface SceneDirectorDeps {
  readonly overlay: HTMLElement;
  /** Parent of each scene's 3D group. */
  readonly stage: Group;
  readonly camera: CameraDirector;
  readonly assets: SceneAssets;
  readonly clock: Clock;
  readonly quality: QualitySettings;
  readonly onLoadingChange: (loading: boolean, progress: number, phase?: string) => void;
}

/**
 * Owns scene lifecycle and transitions. Each request gets a token, so a stale
 * request whose assets finish loading after navigation moves on is dropped.
 */
export class SceneDirector {
  private readonly listeners = new Set<(state: SceneState) => void>();
  private active: ActiveScene | null = null;
  private index = -1;
  private beat = 0;
  private token = 0;
  private direction: NavDirection = 'jump';

  constructor(
    private readonly scenes: readonly SceneDefinition[],
    private readonly deps: SceneDirectorDeps,
  ) {
    if (scenes.length === 0) throw new Error('At least one scene is required.');
  }

  get currentIndex(): number {
    return this.index;
  }

  get count(): number {
    return this.scenes.length;
  }

  indexOf(id: string): number {
    return this.scenes.findIndex((scene) => scene.id === id);
  }

  /**
   * Plays the next beat. Returns false when none is left. Beats are kept out
   * of the URL, so a jump always lands on a whole scene.
   */
  advanceBeat(): boolean {
    const active = this.active;
    if (!active) return false;
    if (this.beat >= (active.instance.beats ?? 1) - 1) return false;

    this.beat += 1;
    active.instance.beat?.(this.beat, false);
    this.emit();
    return true;
  }

  retreatBeat(): boolean {
    const active = this.active;
    if (!active || this.beat <= 0) return false;

    this.beat -= 1;
    active.instance.beat?.(this.beat, false);
    this.emit();
    return true;
  }

  definitionAt(index: number): SceneDefinition | undefined {
    return this.scenes[index];
  }

  subscribe(listener: (state: SceneState) => void): () => void {
    this.listeners.add(listener);
    const state = this.state();
    if (state) listener(state);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async show(target: number): Promise<void> {
    const clamped = Math.min(Math.max(target, 0), this.scenes.length - 1);
    if (clamped === this.index) return;

    const definition = this.scenes[clamped];
    if (!definition) return;

    const direction: NavDirection =
      this.index === -1 ? 'jump' : clamped > this.index ? 'forward' : 'backward';

    const requestToken = ++this.token;

    await this.ensureAssets(definition, requestToken);
    if (requestToken !== this.token) return;

    // Camera first, so the scene can time its entry to the move length.
    const previous = this.index;
    this.teardown(direction);
    const travel = this.moveCamera(definition, direction, previous);
    this.mount(definition, direction, travel);
    this.index = clamped;
    this.direction = direction;

    this.emit();
    this.prefetchNeighbours(clamped);
  }

  private async ensureAssets(definition: SceneDefinition, requestToken: number): Promise<void> {
    const ids = definition.assets ?? [];
    if (ids.length === 0) return;

    const missing = ids.filter((id) => !this.deps.assets.has(id));
    if (missing.length === 0) return;

    this.deps.onLoadingChange(true, 0);
    try {
      await this.deps.assets.load(ids, (loaded, total) => {
        if (requestToken === this.token) {
          this.deps.onLoadingChange(true, total === 0 ? 1 : loaded / total, 'Loading assets');
        }
      });
    } finally {
      if (requestToken === this.token) this.deps.onLoadingChange(false, 1);
    }
  }

  private mount(definition: SceneDefinition, direction: NavDirection, travel: number): void {
    const entryDelay =
      travel > 0
        ? Math.max(travel - TRANSITION.content.settle, TRANSITION.content.minLeadSeconds)
        : 0;

    const layer = document.createElement('section');
    layer.className = 'scene-layer';
    layer.dataset['scene'] = definition.id;
    layer.dataset['direction'] = direction;
    layer.setAttribute('aria-label', definition.title);
    layer.style.setProperty('--entry-delay', `${entryDelay}s`);
    this.deps.overlay.appendChild(layer);

    const group = new Group();
    group.name = `scene:${definition.id}`;
    this.deps.stage.add(group);

    const controller = new AbortController();
    const disposers: Array<() => void> = [];
    const instance = definition.create();

    const context: SceneContext = {
      root: layer,
      stage: group,
      camera: this.deps.camera.camera,
      quality: this.deps.quality,
      entryDelay,
      signal: controller.signal,
      onFrame: (handler: FrameHandler) => {
        disposers.push(this.deps.clock.add(handler));
      },
      onDispose: (fn: () => void) => {
        disposers.push(fn);
      },
    };

    this.active = { instance, layer, group, controller, disposers };
    instance.enter(context, direction);

    // Entering backward lands on the last beat, fully built.
    const total = instance.beats ?? 1;
    this.beat = direction === 'backward' ? total - 1 : 0;
    for (let index = 1; index <= this.beat; index += 1) {
      instance.beat?.(index, true);
    }

    requestAnimationFrame(() => layer.classList.add('is-active'));
    document.title = `${definition.title} — PhD Defense`;
  }

  private teardown(direction: NavDirection): void {
    const active = this.active;
    if (!active) return;
    this.active = null;

    active.controller.abort();
    active.instance.exit?.(direction);

    active.layer.classList.remove('is-active');
    active.layer.classList.add('is-exiting');

    // Deferred so the outgoing scene can animate out first.
    window.setTimeout(() => {
      for (const dispose of active.disposers) dispose();
      this.deps.stage.remove(active.group);
      active.layer.remove();
    }, EXIT_REMOVAL_MS);
  }

  /** Starts the move and returns its length in seconds. */
  private moveCamera(
    definition: SceneDefinition,
    direction: NavDirection,
    previousIndex: number,
  ): number {
    // The first scene snaps into place with no camera move.
    if (direction === 'jump' && previousIndex === -1) {
      this.deps.camera.snapTo(definition.pose);
      return 0;
    }

    // Crossings use their own length and `entryEase` for every threshold. The
    // default symmetric ease reaches the doors at top speed. See
    // `animations/entry.ts`.
    if (direction === 'forward' && definition.crossing) {
      return this.deps.camera.moveTo(definition.pose, {
        seconds: definition.crossing.seconds,
        ease: entryEase,
      });
    }

    if (direction === 'forward' && definition.travel) {
      return this.deps.camera.moveTo(definition.pose, definition.travel);
    }

    // Sequential moves use their natural length. Jumps use a fixed short
    // length so they feel like a cut.
    return this.deps.camera.moveTo(
      definition.pose,
      direction === 'jump' ? { seconds: TRANSITION.jumpSeconds } : {},
    );
  }

  /** Prefetches neighbour assets so next/previous never shows a loader. */
  private prefetchNeighbours(index: number): void {
    for (const offset of [1, -1, 2]) {
      const neighbour = this.scenes[index + offset];
      if (neighbour?.assets?.length) this.deps.assets.prefetch(neighbour.assets);
    }
  }

  private state(): SceneState | null {
    const definition = this.scenes[this.index];
    if (!definition) return null;
    return {
      index: this.index,
      total: this.scenes.length,
      definition,
      direction: this.direction,
      beat: this.beat,
      beats: this.active?.instance.beats ?? 1,
    };
  }

  private emit(): void {
    const state = this.state();
    if (!state) return;
    for (const listener of this.listeners) listener(state);
  }
}
