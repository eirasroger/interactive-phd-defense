import { Group } from 'three';
import { STAGE } from '@/config/presentation';
import { quality } from '@/config/quality';
import { CameraDirector } from '@/engine/camera/CameraDirector';
import { CameraRig } from '@/engine/camera/CameraRig';
import { Clock } from '@/engine/Clock';
import type { EngineOptions } from '@/engine/Engine';
import {
  bindPointerIdle,
  bindPresenterInput,
  bindTouchNavigation,
  toggleFullscreen,
} from '@/engine/Input';
import { Router } from '@/engine/Router';
import { SceneDirector, type SceneAssets, type SceneState } from '@/engine/scene/SceneDirector';
import { bindStageFit } from '@/engine/StageFit';
import { VideoBackdrop, type TravelKind } from './VideoBackdrop';

/** How long a tap waits for a clip still downloading before cutting instead. */
const READY_TIMEOUT_MS = 6000;
/** A wait longer than this marks the page `is-buffering`, which the touch controls show. */
const BUFFERING_CUE_MS = 250;

/** Scenes need no models here: the world they declare is in the video. */
const NO_ASSETS: SceneAssets = {
  has: () => true,
  load: async () => undefined,
  prefetch: () => undefined,
};

type Step = 'forward' | 'backward';

/**
 * Composition root for phones. Scenes, routing and the camera run as on
 * desktop, so DOM timing and anchors match, but the world is drawn by
 * `VideoBackdrop` from clips rendered by `tools/record`.
 */
export class VideoEngine {
  private readonly clock = new Clock();
  private readonly router = new Router();
  private readonly rig = new CameraRig(STAGE.width / STAGE.height);
  private readonly cameraDirector = new CameraDirector(this.rig);
  private readonly backdrop: VideoBackdrop;
  private readonly scenes: SceneDirector;
  private readonly lifetime = new AbortController();

  /** Scene index the backdrop shows or is travelling to. */
  private shown = -1;
  /** True while a travel plays or a tap waits for its clip. */
  private busy = false;
  private queued: Step | null = null;

  constructor(private readonly options: EngineOptions) {
    this.backdrop = new VideoBackdrop(options.container);

    this.scenes = new SceneDirector(options.scenes, {
      overlay: options.overlay,
      stage: new Group(),
      camera: this.cameraDirector,
      assets: NO_ASSETS,
      clock: this.clock,
      quality,
      onLoadingChange: () => undefined,
    });

    this.scenes.subscribe((state) => {
      void this.follow(state);
      options.onState(state);
    });
  }

  start(): void {
    bindStageFit(() => undefined, this.lifetime.signal);
    this.clock.add(() => this.rig.apply());
    this.clock.start();
    this.bindInput();

    let first = true;
    this.router.start((id) => {
      const found = id === null ? -1 : this.scenes.indexOf(id);
      const target = found === -1 ? 0 : found;
      const definition = this.scenes.definitionAt(target);
      if (found === -1 && definition) this.router.replace(definition.id);

      if (!first) {
        void this.scenes.show(target);
        return;
      }
      first = false;
      if (definition) void this.boot(target, definition.id);
    });
  }

  dispose(): void {
    this.lifetime.abort();
    this.clock.stop();
    this.router.stop();
  }

  private async boot(index: number, id: string): Promise<void> {
    this.options.onLoadingChange(true, 0);
    await this.backdrop.start(id, (share) => this.options.onLoadingChange(true, share));
    this.shown = index;
    await this.scenes.show(index);
    this.options.onLoadingChange(false, 1);
    this.prefetchAround(index);
  }

  /** Moves the backdrop to the scene the director now shows. */
  private async follow(state: SceneState): Promise<void> {
    if (state.index === this.shown || this.shown === -1) return;

    const from = this.shown;
    this.shown = state.index;
    const kind: TravelKind | 'cut' =
      state.direction === 'forward' && state.index === from + 1
        ? 'arrive'
        : state.direction === 'backward' && state.index === from - 1
          ? 'return'
          : 'cut';

    this.busy = true;
    this.prefetchAround(state.index);
    await this.backdrop.present(state.definition.id, kind);
    if (this.shown !== state.index) return;
    this.busy = false;

    const queued = this.queued;
    this.queued = null;
    if (queued) this.step(queued);
  }

  readonly next = (): void => this.step('forward');
  readonly previous = (): void => this.step('backward');

  /** Beats play at once. A scene change waits for its clip, and taps during a travel queue. */
  private step(direction: Step): void {
    if (this.busy) {
      this.queued = direction;
      this.backdrop.hurry();
      return;
    }

    const moved = direction === 'forward' ? this.scenes.advanceBeat() : this.scenes.retreatBeat();
    if (moved) return;

    const target = this.scenes.currentIndex + (direction === 'forward' ? 1 : -1);
    const definition = this.scenes.definitionAt(target);
    if (!definition) return;

    this.busy = true;
    const root = document.documentElement;
    const cue = window.setTimeout(() => root.classList.add('is-buffering'), BUFFERING_CUE_MS);
    void this.backdrop
      .ready(definition.id, direction === 'forward' ? 'arrive' : 'return', READY_TIMEOUT_MS)
      .then(() => {
        window.clearTimeout(cue);
        root.classList.remove('is-buffering');
        this.busy = false;
        this.router.navigate(definition.id);
      });
  }

  /** The next travel first, then the way back. */
  private prefetchAround(index: number): void {
    const id = (offset: number): string | undefined => this.scenes.definitionAt(index + offset)?.id;
    const clips: { kind: TravelKind | 'hold'; id: string }[] = [];
    const add = (kind: TravelKind | 'hold', sceneId: string | undefined): void => {
      if (sceneId) clips.push({ kind, id: sceneId });
    };
    add('hold', id(0));
    add('arrive', id(1));
    add('hold', id(1));
    add('return', id(-1));
    add('hold', id(-1));
    this.backdrop.prefetch(clips);
  }

  private navigate(target: number): void {
    const clamped = Math.min(Math.max(target, 0), this.scenes.count - 1);
    const definition = this.scenes.definitionAt(clamped);
    if (definition) this.router.navigate(definition.id);
  }

  private bindInput(): void {
    const { signal } = this.lifetime;
    const { next, previous } = this;

    bindPresenterInput(
      {
        next,
        previous,
        first: () => this.navigate(0),
        last: () => this.navigate(this.scenes.count - 1),
        toggleFullscreen: () => void toggleFullscreen(),
        toggleDiagnostics: () => undefined,
      },
      signal,
    );

    bindTouchNavigation({ next, previous }, signal);
    bindPointerIdle(signal);
  }
}
