// Random access to a file's bytes, wherever they live: a Blob (a file the user just picked), a
// Uint8Array in memory, or the chunks a book is stored as in IndexedDB (storage/db.ts). The ZIP
// reader only ever asks for the ranges it needs, so a large book is never read whole.

export interface ByteSource {
  readonly size: number;
  /** Bytes in [start, end), clamped to the file. */
  read(start: number, end: number): Promise<Uint8Array>;
}

export function blobSource(blob: Blob): ByteSource {
  return {
    size: blob.size,
    read: async (start, end) => new Uint8Array(await blob.slice(start, end).arrayBuffer()),
  };
}

export function bytesSource(bytes: Uint8Array): ByteSource {
  return {
    size: bytes.length,
    read: async (start, end) => bytes.subarray(Math.max(0, start), Math.min(bytes.length, end)),
  };
}

export function toSource(input: ByteSource | Blob | Uint8Array): ByteSource {
  if (input instanceof Blob) return blobSource(input);
  if (input instanceof Uint8Array) return bytesSource(input);
  return input;
}

/** The bytes in [start, end) as a stream, read `step` bytes at a time. */
export function rangeStream(source: ByteSource, start: number, end: number, step = 256 * 1024): ReadableStream<Uint8Array> {
  let at = start;
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        if (at >= end) {
          controller.close();
          return;
        }
        const next = Math.min(end, at + step);
        const bytes = await source.read(at, next);
        at = next;
        if (bytes.length === 0) controller.close();
        else controller.enqueue(bytes);
      },
    },
    { highWaterMark: 1 },
  );
}

export async function readAll(source: ByteSource): Promise<Uint8Array> {
  return source.read(0, source.size);
}
