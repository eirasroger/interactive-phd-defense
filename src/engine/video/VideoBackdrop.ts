import manifest from '@/assets/video-manifest.json';
import { ClipCache } from './ClipCache';
import './video-backdrop.css';

export type TravelKind = 'arrive' | 'return';

const BASE = `${import.meta.env.BASE_URL}video/`;
const fileUrl = (file: string): string => `${BASE}${file}?v=${manifest.version}`;
const holdOf = (id: string): string => `hold-${id}`;
const posterOf = (id: string): string => fileUrl(`poster-${id}.jpg`);

/** Clips kept in memory: the current scene and its neighbours, about 25 MB. */
const CACHED_CLIPS = 6;
/** Seconds to blend a hold into a travel as it starts, hiding the ambient phase change. */
const TRAVEL_IN = 0.25;
/** Seconds to blend a return travel or a cut into the hold that follows. */
const SETTLE_IN = 0.5;
const HURRY_RATE = 3;

function createVideo(): HTMLVideoElement {
  const video = document.createElement('video');
  video.className = 'backdrop-video';
  video.muted = true;
  video.defaultMuted = true;
  video.playsInline = true;
  video.disableRemotePlayback = true;
  video.preload = 'auto';
  video.setAttribute('muted', '');
  video.setAttribute('playsinline', '');
  video.setAttribute('aria-hidden', 'true');
  return video;
}

/**
 * Shows the 3D world as pre-rendered video. Every scene has a seamless hold
 * loop that starts on the frame its arrival travel ends on, and a poster of
 * that frame. Two hold elements alternate so the next hold is decoded before
 * the travel above it ends.
 */
export class VideoBackdrop {
  readonly element: HTMLElement;
  private readonly cache = new ClipCache((name) => fileUrl(`${name}.mp4`), CACHED_CLIPS);
  private readonly travel = createVideo();
  private readonly holds = [createVideo(), createVideo()] as const;
  private front = 0;
  private token = 0;
  private finishTravel: (() => void) | null = null;

  constructor(container: HTMLElement) {
    this.element = document.createElement('div');
    this.element.className = 'video-backdrop';
    this.travel.classList.add('is-travel');
    this.element.append(...this.holds, this.travel);
    container.append(this.element);

    for (const hold of this.holds) hold.loop = true;

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) void this.frontHold.play().catch(() => undefined);
    });
  }

  private get frontHold(): HTMLVideoElement {
    return this.holds[this.front] as HTMLVideoElement;
  }

  private get backHold(): HTMLVideoElement {
    return this.holds[1 - this.front] as HTMLVideoElement;
  }

  has(name: string): boolean {
    return name in manifest.clips;
  }

  /** Shows the first scene. Resolves once its poster is painted. */
  async start(id: string, onProgress: (share: number) => void): Promise<void> {
    const hold = this.frontHold;
    hold.classList.add('is-shown', 'is-front');
    await this.loadPoster(hold, id, onProgress);
    void this.attachHold(hold, id, ++this.token);
  }

  /** Resolves once a travel and the hold after it can play, or after `timeoutMs`. */
  async ready(id: string, kind: TravelKind, timeoutMs: number): Promise<void> {
    const names = [`${kind}-${id}`, holdOf(id)].filter((name) => this.has(name));
    const loads = names.map((name) => this.cache.get(name).catch(() => undefined));
    await Promise.race([Promise.all(loads), new Promise((resolve) => setTimeout(resolve, timeoutMs))]);
  }

  /** Plays the travel into scene `id`, or cuts to it. Resolves when its hold is showing. */
  present(id: string, kind: TravelKind | 'cut'): Promise<void> {
    this.finishTravel?.();
    const token = ++this.token;
    const name = `${kind}-${id}`;
    if (kind === 'cut' || !this.cache.has(name)) return this.cut(id, token);
    return this.playTravel(id, kind, name, token);
  }

  /** Speeds up the travel in flight, for a presenter tapping ahead. */
  hurry(): void {
    if (!this.travel.paused) this.travel.playbackRate = HURRY_RATE;
  }

  /** Downloads clips in the order given, for the scenes around the current one. */
  prefetch(clips: readonly { kind: TravelKind | 'hold'; id: string }[]): void {
    const names = clips.map(({ kind, id }) => `${kind}-${id}`).filter((name) => this.has(name));
    this.cache.prefetch(names);
    for (const { kind, id } of clips) {
      if (kind === 'hold') new Image().src = posterOf(id);
    }
  }

  private async playTravel(id: string, kind: TravelKind, name: string, token: number): Promise<void> {
    const travel = this.travel;
    const incoming = this.backHold;
    const outgoing = this.frontHold;

    travel.src = await this.cache.get(name);
    travel.playbackRate = 1;
    travel.currentTime = 0;
    try {
      await travel.play();
    } catch {
      return this.cut(id, token);
    }
    if (token !== this.token) return;

    // Blend in over the outgoing hold, then stage the incoming hold beneath.
    travel.style.setProperty('--fade', `${TRAVEL_IN}s`);
    travel.classList.add('is-shown');
    void this.loadPoster(incoming, id);
    void this.attachHold(incoming, id, token, false);

    await new Promise<void>((resolve) => {
      const done = (): void => {
        travel.removeEventListener('ended', done);
        this.finishTravel = null;
        resolve();
      };
      this.finishTravel = done;
      travel.addEventListener('ended', done);
    });
    if (token !== this.token) return;

    incoming.classList.add('is-shown', 'is-front');
    outgoing.classList.remove('is-front');
    void incoming.play().catch(() => undefined);

    // An arrival ends on the hold's first frame, so it hands over in one frame.
    travel.style.setProperty('--fade', kind === 'arrive' ? '0s' : `${SETTLE_IN}s`);
    travel.classList.remove('is-shown');
    this.retire(outgoing);
    this.front = 1 - this.front;
  }

  private async cut(id: string, token: number): Promise<void> {
    const incoming = this.backHold;
    const outgoing = this.frontHold;
    this.travel.pause();
    this.travel.classList.remove('is-shown');

    await this.loadPoster(incoming, id);
    if (token !== this.token) return;
    incoming.style.setProperty('--fade', `${SETTLE_IN}s`);
    incoming.classList.add('is-shown', 'is-front');
    outgoing.classList.remove('is-front');
    this.front = 1 - this.front;
    window.setTimeout(() => {
      if (token === this.token) this.retire(outgoing);
    }, SETTLE_IN * 1000);
    await this.attachHold(incoming, id, token);
  }

  /** Points a hold at its loop. Plays it unless `play` is false. */
  private async attachHold(video: HTMLVideoElement, id: string, token: number, play = true): Promise<void> {
    if (!this.has(holdOf(id))) return;
    const url = await this.cache.get(holdOf(id)).catch(() => null);
    if (!url || token !== this.token) return;
    if (video.src !== url) {
      video.src = url;
      video.load();
    }
    if (play) await video.play().catch(() => undefined);
  }

  /** Sets the poster, which is the hold's first frame, and waits for it to decode. */
  private async loadPoster(video: HTMLVideoElement, id: string, onProgress?: (share: number) => void): Promise<void> {
    const url = posterOf(id);
    video.poster = url;
    const image = new Image();
    image.src = url;
    await image.decode().catch(() => undefined);
    onProgress?.(1);
  }

  private retire(video: HTMLVideoElement): void {
    video.classList.remove('is-shown', 'is-front');
    video.style.removeProperty('--fade');
    video.pause();
    video.removeAttribute('src');
    video.removeAttribute('poster');
    video.load();
  }
}
