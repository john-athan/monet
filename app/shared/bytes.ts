/** Blob and the compression APIs require an ordinary ArrayBuffer. Preserve the byte range,
 *  copying only views backed by shared memory. */
export function localBytes(view: Uint8Array): Uint8Array<ArrayBuffer> {
  const { buffer, byteOffset, byteLength } = view;
  return buffer instanceof ArrayBuffer ? new Uint8Array(buffer, byteOffset, byteLength) : new Uint8Array(view);
}
