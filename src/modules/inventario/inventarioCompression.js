/**
 * Utilidades de compresión gzip (CompressionStream nativo con fallback automático a fflate)
 * y particionado binario para paquetes compactos en Firestore (<= 700 KB por chunk).
 */

import { gzipSync, gunzipSync } from 'fflate';

export const CHUNK_MAX_BYTES = 700 * 1024; // 700 KB exactos

function hasNativeGzipStreams() {
  return (
    typeof CompressionStream !== 'undefined' &&
    typeof DecompressionStream !== 'undefined' &&
    typeof Response !== 'undefined'
  );
}

/**
 * Comprime un objeto JSON a Uint8Array en formato gzip.
 */
export async function gzipJsonPayload(payloadObj) {
  const jsonStr = JSON.stringify(payloadObj);
  const rawBytes = new TextEncoder().encode(jsonStr);

  if (hasNativeGzipStreams()) {
    try {
      const cs = new CompressionStream('gzip');
      const writer = cs.writable.getWriter();
      writer.write(rawBytes);
      writer.close();
      const compressedBuf = await new Response(cs.readable).arrayBuffer();
      return new Uint8Array(compressedBuf);
    } catch (_nativeErr) {
      // Respaldo automático con fflate si el stream nativo falla en algún dispositivo
    }
  }

  return gzipSync(rawBytes, { level: 6 });
}

/**
 * Descomprime un Uint8Array gzip y devuelve el objeto JSON parseado.
 */
export async function gunzipJsonPayload(compressedUint8) {
  const input = compressedUint8 instanceof Uint8Array
    ? compressedUint8
    : new Uint8Array(compressedUint8);

  if (hasNativeGzipStreams()) {
    try {
      const ds = new DecompressionStream('gzip');
      const writer = ds.writable.getWriter();
      writer.write(input);
      writer.close();
      const rawBuf = await new Response(ds.readable).arrayBuffer();
      const jsonStr = new TextDecoder().decode(rawBuf);
      return JSON.parse(jsonStr);
    } catch (_nativeErr) {
      // Fallback a fflate
    }
  }

  const decompressed = gunzipSync(input);
  const jsonStr = new TextDecoder().decode(decompressed);
  return JSON.parse(jsonStr);
}

/**
 * Divide un Uint8Array en fragmentos de máximo `maxBytes` bytes.
 */
export function splitIntoChunks(uint8Array, maxBytes = CHUNK_MAX_BYTES) {
  const source = uint8Array instanceof Uint8Array ? uint8Array : new Uint8Array(uint8Array);
  if (source.byteLength === 0) return [new Uint8Array(0)];

  const chunks = [];
  for (let offset = 0; offset < source.byteLength; offset += maxBytes) {
    chunks.push(source.slice(offset, Math.min(offset + maxBytes, source.byteLength)));
  }
  return chunks;
}

/**
 * Concatena fragmentos Uint8Array ordenados en un único Uint8Array.
 */
export function concatChunks(chunkArrays = []) {
  const normalized = chunkArrays.map(c => (c instanceof Uint8Array ? c : new Uint8Array(c)));
  const totalBytes = normalized.reduce((sum, c) => sum + c.byteLength, 0);
  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const part of normalized) {
    merged.set(part, offset);
    offset += part.byteLength;
  }
  return merged;
}
