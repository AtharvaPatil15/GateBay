/**
 * The plate reader boundary (FR-27, ADR-007). The rest of the app only knows this interface, so the engine can be
 * swapped. A reader that cannot answer throws ReaderUnavailable; the caller turns that into "type it instead".
 */
export interface PlateCandidate {
  text: string;
  /** 0 to 1. */
  confidence: number;
}

export interface PlateReader {
  /** The image has already been validated and re-encoded by the app. Best candidate first; empty means no plate seen. */
  read(image: Buffer): Promise<PlateCandidate[]>;
}

export class ReaderUnavailable extends Error {
  constructor(public readonly why: 'not_configured' | 'timeout' | 'down' | 'bad_answer') {
    super(`reader_${why}`);
  }
}

/** The open-source engine, run as a small service next to the app (services/reader). */
export class HttpPlateReader implements PlateReader {
  constructor(
    private readonly url: string,
    private readonly timeoutMs: number,
    private readonly fetchFn: typeof fetch = fetch,
    /** Shared with the reader, so nothing else on its network can use it. */
    private readonly secret?: string,
  ) {}

  async read(image: Buffer): Promise<PlateCandidate[]> {
    let res: Response;
    try {
      res = await this.fetchFn(`${this.url}/read`, {
        method: 'POST',
        headers: {
          'Content-Type': 'image/jpeg',
          ...(this.secret ? { 'X-Reader-Secret': this.secret } : {}),
        },
        body: new Uint8Array(image),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      throw new ReaderUnavailable(
        e instanceof Error && e.name === 'TimeoutError' ? 'timeout' : 'down',
      );
    }
    // The guard only sees "type it instead", so say it where the operator looks.
    if (res.status === 401) console.error('plate reader: READER_SECRET is missing or wrong');
    if (!res.ok) throw new ReaderUnavailable(res.status === 422 ? 'bad_answer' : 'down');
    const body = (await res.json().catch(() => null)) as { candidates?: unknown } | null;
    if (!body || !Array.isArray(body.candidates)) throw new ReaderUnavailable('bad_answer');
    const out: PlateCandidate[] = [];
    for (const c of body.candidates) {
      const t = (c as { text?: unknown }).text;
      const k = (c as { confidence?: unknown }).confidence;
      if (typeof t === 'string' && /^[A-Z0-9]{4,12}$/.test(t) && typeof k === 'number')
        out.push({ text: t, confidence: Math.min(1, Math.max(0, k)) });
    }
    return out;
  }
}
