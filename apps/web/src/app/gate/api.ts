import type { Send } from './send';

/**
 * Called when any request is answered 401: the session is gone, so the saved data must go (set by the component).
 * `why` is the server's code, in the words of `lostCode`.
 */
let onSessionLost: ((why: string) => void) | null = null;
export const whenSessionLost = (fn: ((why: string) => void) | null) => {
  onSessionLost = fn;
};

/** Whatever is wrong with the signature, the guard can do one thing about it: sign in again. */
export const lostCode = (code: string): string => (code.startsWith('proof_') ? 'key_lost' : code);

/** Reads our server's JSON answer. An error becomes a thrown Error with the code as its message. */
export async function answer<T>(res: Response): Promise<T> {
  const json = await res.json().catch(() => ({}));
  const code = lostCode(String(json?.error?.code ?? 'generic'));
  if (res.status === 401) onSessionLost?.(code);
  if (!res.ok) throw Object.assign(new Error(code), { api: true, status: res.status });
  return json as T;
}

export const call = async <T>(send: Send, path: string, body?: unknown): Promise<T> =>
  answer<T>(
    await send(
      path,
      body === undefined ? { method: 'GET' } : { method: 'POST', body: JSON.stringify(body) },
    ),
  );

/** Shrinks a phone photo to at most 1280 px on the long side. A convenience only: the server checks and re-encodes. */
export async function shrink(file: File): Promise<Blob> {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, 1280 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k);
  c.height = Math.round(bmp.height * k);
  c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  return new Promise((ok, no) =>
    c.toBlob((b) => (b ? ok(b) : no(new Error('image_unreadable'))), 'image/jpeg', 0.85),
  );
}

export interface PhotoRead {
  status: 'ok' | 'none' | 'unavailable';
  plateReadId: string;
  candidates: { text: string; confidence: number }[];
}
