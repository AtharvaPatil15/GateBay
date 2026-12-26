/**
 * Reads a request body with a running byte count and stops at the limit, so a body that hides its length (chunked)
 * is cut off there instead of being held in memory first. Returns null when the body is larger than `max` bytes.
 */
export async function readBody(
  req: { body: ReadableStream<Uint8Array> | null; headers: Headers },
  max: number,
): Promise<Buffer | null> {
  if (Number(req.headers.get('content-length') ?? 0) > max) return null; // refused before reading anything
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = req.body?.getReader();
  if (reader)
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > max) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  return Buffer.concat(chunks);
}
