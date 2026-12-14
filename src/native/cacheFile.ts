import { Directory, Filesystem } from '@capacitor/filesystem'

// The bridge only carries strings: 3 MiB of bytes → 4 MiB of base64 per call.
const CHUNK_BYTES = 3 * 1024 * 1024

function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',', 2)[1] ?? '')
    reader.onerror = () => reject(reader.error ?? new Error('could not read the file'))
    reader.readAsDataURL(blob)
  })
}

/** Writes a blob to the app cache in chunks, so native code can read it. Returns its file:// URI. */
export async function writeToCache(
  blob: Blob,
  path: string,
  onProgress?: (fraction: number) => void,
): Promise<string> {
  const report = (bytes: number) => onProgress?.(Math.min(1, bytes / blob.size))
  const { uri } = await Filesystem.writeFile({
    path,
    data: await toBase64(blob.slice(0, CHUNK_BYTES)),
    directory: Directory.Cache,
    recursive: true,
  })
  report(CHUNK_BYTES)
  for (let at = CHUNK_BYTES; at < blob.size; at += CHUNK_BYTES) {
    await Filesystem.appendFile({ path, data: await toBase64(blob.slice(at, at + CHUNK_BYTES)), directory: Directory.Cache })
    report(at + CHUNK_BYTES)
  }
  return uri
}

/** Removes a cache folder from a previous take; missing is fine. */
export async function clearCache(path: string): Promise<void> {
  await Filesystem.rmdir({ path, directory: Directory.Cache, recursive: true }).catch(() => undefined)
}
