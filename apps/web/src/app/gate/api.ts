/** Called when any request is answered 401: the session is gone, so the saved data must go (set by the component). */
let onSessionLost: (() => void) | null = null;
export const whenSessionLost = (fn: (() => void) | null) => {
  onSessionLost = fn;
};
export const sessionLost = () => onSessionLost?.();

export async function call<T>(csrf: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json', 'x-csrf': csrf },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const json = await res.json().catch(() => ({}));
  if (res.status === 401) sessionLost();
  if (!res.ok)
    throw Object.assign(new Error(json?.error?.code ?? 'generic'), {
      api: true,
      status: res.status,
    });
  return json as T;
}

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
