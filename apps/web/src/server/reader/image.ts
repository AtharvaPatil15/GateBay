import sharp from 'sharp';
import { AppError, invalid } from '@gatebay/shared';

export const MAX_BYTES = 3 * 1024 * 1024;
export const MAX_PIXELS = 4_000_000;
const LONG_SIDE = 1600;

/** What the file starts with, not what it is called or what the browser says (FR-28). */
function sniff(b: Buffer): 'jpeg' | 'png' | 'webp' | null {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (
    b.length > 8 &&
    b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  )
    return 'png';
  if (
    b.length > 12 &&
    b.toString('ascii', 0, 4) === 'RIFF' &&
    b.toString('ascii', 8, 12) === 'WEBP'
  )
    return 'webp';
  return null;
}

/**
 * Checks an uploaded photo and returns a fresh JPEG made by the server. The type comes from the file signature, the
 * size is limited in bytes and in pixels (read from the header, so a small file that unpacks huge is refused before
 * it is decoded), and the picture is decoded and written again, which drops every piece of metadata (location,
 * camera, time). Only this new file is stored or sent to the reader.
 */
export async function prepareImage(input: Buffer): Promise<Buffer> {
  if (input.length === 0) throw invalid('image_empty');
  if (input.length > MAX_BYTES) throw invalid('image_too_large');
  if (!sniff(input)) throw invalid('invalid_image_type');
  try {
    const meta = await sharp(input, { limitInputPixels: MAX_PIXELS, failOn: 'error' }).metadata();
    if (!meta.width || !meta.height || meta.width * meta.height > MAX_PIXELS)
      throw invalid('image_too_large');
    return await sharp(input, { limitInputPixels: MAX_PIXELS, failOn: 'error' })
      .rotate() // honour the phone's orientation, then the tag itself is dropped
      .resize({ width: LONG_SIDE, height: LONG_SIDE, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 88 })
      .toBuffer();
  } catch (e) {
    if (e instanceof AppError) throw e;
    if (e instanceof Error && /pixel limit/i.test(e.message)) throw invalid('image_too_large');
    throw invalid('image_unreadable');
  }
}
