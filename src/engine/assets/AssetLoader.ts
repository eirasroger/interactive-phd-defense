import { LoadingManager, type Texture, TextureLoader } from 'three';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { quality } from '@/config/quality';

export type AssetKind = 'model' | 'texture';

export interface AssetEntry {
  readonly id: string;
  readonly url: string;
  readonly kind: AssetKind;
}

/** `loaded` is fractional: assets still downloading count by their share of bytes received. */
export type ProgressHandler = (loaded: number, total: number) => void;

/**
 * Loads and caches models and textures. Each asset is fetched once and kept
 * for the whole presentation, so revisited scenes appear instantly. The Draco
 * decoder ships in the bundle and loads on the first compressed model.
 */
export class AssetLoader {
  private readonly manager = new LoadingManager();
  private readonly gltf: GLTFLoader;
  private readonly textures: TextureLoader;
  private readonly draco: DRACOLoader;

  private readonly entries = new Map<string, AssetEntry>();
  private readonly cache = new Map<string, Promise<GLTF | Texture>>();

  constructor() {
    // No setDecoderPath needed: Vite rewrites three's
    // `new URL(..., import.meta.url)` decoder URLs to bundled asset paths.
    this.draco = new DRACOLoader(this.manager);

    this.gltf = new GLTFLoader(this.manager);
    this.gltf.setDRACOLoader(this.draco);

    this.textures = new TextureLoader(this.manager);
  }

  register(entries: readonly AssetEntry[]): void {
    for (const entry of entries) this.entries.set(entry.id, entry);
  }

  /** Resolves once every requested asset is available. */
  async load(ids: readonly string[], onProgress?: ProgressHandler): Promise<void> {
    const shares = new Map(ids.map((id) => [id, this.resolved.has(id) ? 1 : 0]));
    const report = (): void => {
      let loaded = 0;
      for (const share of shares.values()) loaded += share;
      onProgress?.(loaded, ids.length);
    };

    report();
    await Promise.all(
      ids.map(async (id) => {
        await this.request(id, (share) => {
          shares.set(id, share);
          report();
        });
        shares.set(id, 1);
        report();
      }),
    );
  }

  /** Warms the cache without blocking. Errors are ignored. */
  prefetch(ids: readonly string[]): void {
    for (const id of ids) {
      void this.request(id).catch(() => undefined);
    }
  }

  model(id: string): GLTF {
    const value = this.resolved.get(id);
    if (!value) throw new Error(`Model "${id}" was not loaded before use.`);
    return value as GLTF;
  }

  texture(id: string): Texture {
    const value = this.resolved.get(id);
    if (!value) throw new Error(`Texture "${id}" was not loaded before use.`);
    return value as Texture;
  }

  has(id: string): boolean {
    return this.resolved.has(id);
  }

  private readonly resolved = new Map<string, GLTF | Texture>();

  private readonly listeners = new Map<string, Set<(share: number) => void>>();

  private request(id: string, onShare?: (share: number) => void): Promise<GLTF | Texture> {
    if (onShare) {
      const listeners = this.listeners.get(id) ?? new Set();
      listeners.add(onShare);
      this.listeners.set(id, listeners);
    }

    const existing = this.cache.get(id);
    if (existing) return existing;

    const entry = this.entries.get(id);
    if (!entry) {
      return Promise.reject(new Error(`Unknown asset "${id}". Register it in the manifest.`));
    }

    const promise =
      entry.kind === 'model'
        ? this.loadModel(entry.url, (share) => this.listeners.get(id)?.forEach((listener) => listener(share)))
        : this.loadTexture(entry.url);

    const tracked = promise.then((value) => {
      this.listeners.delete(id);
      this.resolved.set(id, value);
      return value;
    });

    this.cache.set(id, tracked);
    return tracked;
  }

  /** Bytes are 90% of a model's share; parsing and decoding are the rest. */
  private loadModel(url: string, onShare: (share: number) => void): Promise<GLTF> {
    return this.gltf.loadAsync(url, (event) => {
      if (event.lengthComputable && event.total > 0) onShare(0.9 * (event.loaded / event.total));
    });
  }

  private async loadTexture(url: string): Promise<Texture> {
    const texture = await this.textures.loadAsync(url);
    texture.anisotropy = quality.anisotropy;
    return texture;
  }

  dispose(): void {
    this.draco.dispose();
    for (const value of this.resolved.values()) {
      if ('isTexture' in value) (value as Texture).dispose();
    }
    this.resolved.clear();
    this.cache.clear();
  }
}
