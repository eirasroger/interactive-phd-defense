/**
 * Downloads clips whole and serves them as blob URLs. iOS ignores `preload`,
 * so a clip fetched this way is the only kind that plays the moment it is
 * asked to. Prefetches run one at a time in priority order.
 */
export class ClipCache {
  private readonly entries = new Map<string, Promise<string>>();
  private readonly ready = new Map<string, string>();
  /** Most recently used last. */
  private readonly recency: string[] = [];
  private queue: string[] = [];
  private pumping = false;

  constructor(
    private readonly urlOf: (name: string) => string,
    private readonly limit: number,
  ) {}

  has(name: string): boolean {
    return this.ready.has(name);
  }

  /** Resolves to a blob URL. `onProgress` gets the share of bytes received. */
  get(name: string, onProgress?: (share: number) => void): Promise<string> {
    this.touch(name);
    const existing = this.entries.get(name);
    if (existing) return existing;

    const entry = download(this.urlOf(name), onProgress).then(
      (blob) => {
        const url = URL.createObjectURL(blob);
        this.ready.set(name, url);
        this.evict();
        return url;
      },
      (error: unknown) => {
        this.entries.delete(name);
        throw error;
      },
    );
    this.entries.set(name, entry);
    return entry;
  }

  /** Replaces the prefetch queue. The download in flight is kept. */
  prefetch(names: readonly string[]): void {
    for (const name of names) this.touch(name);
    this.queue = names.filter((name) => !this.entries.has(name));
    void this.pump();
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      for (let name = this.queue.shift(); name; name = this.queue.shift()) {
        await this.get(name).catch(() => undefined);
      }
    } finally {
      this.pumping = false;
    }
  }

  private touch(name: string): void {
    const at = this.recency.indexOf(name);
    if (at !== -1) this.recency.splice(at, 1);
    this.recency.push(name);
  }

  /** Drops the least recently used clips beyond the limit. */
  private evict(): void {
    while (this.ready.size > this.limit) {
      const name = this.recency.find((candidate) => this.ready.has(candidate));
      if (!name) return;
      const url = this.ready.get(name) as string;
      if (isPlaying(url)) {
        this.touch(name);
        continue;
      }
      URL.revokeObjectURL(url);
      this.ready.delete(name);
      this.entries.delete(name);
      this.recency.splice(this.recency.indexOf(name), 1);
    }
  }
}

function isPlaying(url: string): boolean {
  return [...document.querySelectorAll('video')].some((video) => video.src === url);
}

async function download(url: string, onProgress?: (share: number) => void): Promise<Blob> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);

  const total = Number(response.headers.get('content-length')) || 0;
  if (!onProgress || !response.body || total === 0) return response.blob();

  const reader = response.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.byteLength;
    onProgress(Math.min(received / total, 1));
  }
  return new Blob(chunks, { type: 'video/mp4' });
}
