export type MultipartPart =
  | { name: string; value: string }
  | { name: string; file: File }

export type MultipartBody = {
  body: Uint8Array<ArrayBuffer>
  contentType: string
}

const encoder = new TextEncoder()

function headerValue(value: string): string {
  return value.replace(/[\r\n]/g, ' ').replace(/["\\]/g, (match) => `\\${match}`)
}

async function readFile(file: File): Promise<Uint8Array<ArrayBuffer>> {
  if (typeof file.arrayBuffer === 'function') {
    return new Uint8Array(await file.arrayBuffer())
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(reader.error ?? new Error('无法读取上传文件。'))
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer))
    reader.readAsArrayBuffer(file)
  })
}

/** Use the SDK's native form serializer only when every filename and Web API are compatible. */
export function supportsNativeMultipart(files: readonly File[]): boolean {
  if (typeof window === 'undefined' || files.length === 0) return false
  // The native encoder percent-escapes quotes and line breaks in filenames.
  // Preserve the existing parser-visible filename for these legacy cases.
  if (files.some((file) => /["\\\r\n]/.test(file.name))) return false
  try {
    if (!files.every((file) => file instanceof File && file instanceof Blob && typeof file.stream === 'function')) return false
    // Some embedded/test DOMs expose FormData from a different realm than
    // Request. Probe with no file bytes: Request may silently emit text/plain.
    const probe = new FormData()
    probe.append('file', new File([], 'multipart-probe'))
    return new Request('https://multipart-probe.invalid/', { method: 'POST', body: probe })
      .headers.get('Content-Type')?.startsWith('multipart/form-data;') === true
  } catch {
    return false
  }
}

/**
 * Serialize multipart bytes without passing File objects between DOM realms.
 * Embedded browsers and jsdom can expose mutually incompatible File/FormData
 * constructors even though both implement the web platform contract.
 */
export async function createMultipartBody(parts: MultipartPart[]): Promise<MultipartBody> {
  const token = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`
  const boundary = `----qunxue-${token}`
  const chunks: Uint8Array<ArrayBuffer>[] = []

  for (const part of parts) {
    const name = headerValue(part.name)
    if ('file' in part) {
      chunks.push(encoder.encode(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"; filename="${headerValue(part.file.name)}"\r\nContent-Type: ${part.file.type || 'application/octet-stream'}\r\n\r\n`,
      ))
      chunks.push(await readFile(part.file))
      chunks.push(encoder.encode('\r\n'))
    } else {
      chunks.push(encoder.encode(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${part.value}\r\n`,
      ))
    }
  }
  chunks.push(encoder.encode(`--${boundary}--\r\n`))

  const body = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.byteLength, 0))
  let offset = 0
  for (const chunk of chunks) {
    body.set(chunk, offset)
    offset += chunk.byteLength
  }
  return { body, contentType: `multipart/form-data; boundary=${boundary}` }
}
