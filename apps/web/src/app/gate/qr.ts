/** Reading a visitor pass with the camera (AC-PASS-10). The page only ever compares scanned text, it never opens it. */

export type PassEntry = { token: string } | { code: string };

const TOKEN = /^[A-Za-z0-9_-]{43}$/;

/**
 * What a QR code says, if it is one of ours: the token a pass page shows as its QR, a link to a pass page of this very
 * site, or a six-digit code. Anything else is null.
 */
export function readPass(text: string, origin: string): PassEntry | null {
  const t = text.trim();
  if (TOKEN.test(t)) return { token: t };
  if (/^\d{3} ?\d{3}$/.test(t)) return { code: t.replace(' ', '') };
  let url: URL;
  try {
    url = new URL(t);
  } catch {
    return null;
  }
  const token = /^\/p\/([^/]+)$/.exec(url.pathname)?.[1];
  // `origin` leaves out a name and password, so those are looked at on their own.
  const ours = url.origin === origin && !url.username && !url.password;
  return ours && token && TOKEN.test(token) ? { token } : null;
}

/** The browser's own reader. Chrome on Android has it; TypeScript does not know it yet. */
interface Detector {
  detect(v: HTMLVideoElement): Promise<{ rawValue: string }[]>;
}
type DetectorClass = {
  new (o: { formats: string[] }): Detector;
  getSupportedFormats(): Promise<string[]>;
};

/** Finds the text of a QR code in the current camera picture, or null. The picture never leaves the phone. */
export type QrReader = (video: HTMLVideoElement) => Promise<string | null>;

export async function qrReader(): Promise<QrReader> {
  const Native = (window as { BarcodeDetector?: DetectorClass }).BarcodeDetector;
  // Some browsers have the class but no QR support behind it.
  const formats = (await Native?.getSupportedFormats().catch(() => null)) ?? [];
  if (Native && formats.includes('qr_code')) {
    const d = new Native({ formats: ['qr_code'] });
    return async (v) => (await d.detect(v))[0]?.rawValue ?? null;
  }
  // Fetched only here, so a phone that can do without never downloads it.
  const { default: decodeQR } = await import('qr/decode.js');
  const c = document.createElement('canvas');
  const g = c.getContext('2d', { willReadFrequently: true })!;
  return async (v) => {
    const k = Math.min(1, 800 / Math.max(v.videoWidth, v.videoHeight));
    c.width = Math.round(v.videoWidth * k);
    c.height = Math.round(v.videoHeight * k);
    g.drawImage(v, 0, 0, c.width, c.height);
    try {
      return decodeQR(g.getImageData(0, 0, c.width, c.height));
    } catch {
      return null; // no code in this picture
    }
  };
}
