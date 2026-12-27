import QRCode from 'qrcode';
import decodeQR from 'qr/decode.js';
import { describe, expect, it } from 'vitest';
import { readPass } from '../src/app/gate/qr';
import { tokenFor } from '../src/server/passes';

const SITE = 'https://gate.example';
const token = tokenFor('a secret', 'a pass');

describe('what the camera reads (AC-PASS-10)', () => {
  it('accepts the token a pass page shows, a link to it, or a six-digit code', () => {
    expect(readPass(token, SITE)).toEqual({ token });
    expect(readPass(` ${token}\n`, SITE)).toEqual({ token });
    expect(readPass(`${SITE}/p/${token}`, SITE)).toEqual({ token });
    expect(readPass(`${SITE}/p/${token}?lang=hi`, SITE)).toEqual({ token });
    expect(readPass('012345', SITE)).toEqual({ code: '012345' });
    expect(readPass('012 345', SITE)).toEqual({ code: '012345' });
  });

  it('accepts nothing else', () => {
    for (const t of [
      '',
      'hello',
      '12345',
      '1234567',
      token.slice(1),
      `${token}A`,
      `https://evil.example/p/${token}`,
      `http://gate.example/p/${token}`,
      `https://gate.example:8443/p/${token}`,
      `https://gate.example@evil.example/p/${token}`,
      `https://me:pw@gate.example/p/${token}`,
      `${SITE}/r/${token}`,
      `${SITE}/p/${token}/more`,
      `${SITE}/p/short`,
      `javascript:alert(1)//p/${token}`,
      `data:text/html,/p/${token}`,
      'WIFI:S:x;T:WPA;P:y;;',
    ])
      expect([t, readPass(t, SITE)]).toEqual([t, null]);
  });

  it('is read from the very QR code the pass page makes, by the decoder used where the browser has none', () => {
    const { modules } = QRCode.create(token);
    const scale = 6;
    const margin = 4;
    const width = (modules.size + 2 * margin) * scale;
    const data = new Uint8ClampedArray(width * width * 4).fill(255);
    for (let y = 0; y < width; y++)
      for (let x = 0; x < width; x++) {
        const col = Math.floor(x / scale) - margin;
        const row = Math.floor(y / scale) - margin;
        const inside = col >= 0 && row >= 0 && col < modules.size && row < modules.size;
        if (inside && modules.get(row, col))
          data.fill(0, (y * width + x) * 4, (y * width + x) * 4 + 3);
      }
    expect(decodeQR({ width, height: width, data })).toBe(token);
  });
});
