/**
 * A minimal read-only ZIP reader for Office documents. Entries inflate with the
 * platform's DecompressionStream; nothing is executed and no library is loaded.
 */
interface Entry {
  name: string;
  method: number;
  compressedSize: number;
  size: number;
  offset: number;
}

/** A slide deck's single part never needs to be larger than this. */
export const ZIP_ENTRY_LIMIT = 200 * 1024 * 1024;

export class ZipArchive {
  private constructor(
    private bytes: Uint8Array,
    private entries: Map<string, Entry>,
  ) {}

  static open(buffer: ArrayBuffer | Uint8Array) {
    const bytes =
      buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let end = -1;
    for (
      let i = bytes.length - 22;
      i >= Math.max(0, bytes.length - 22 - 65535);
      i--
    )
      if (view.getUint32(i, true) === 0x06054b50) {
        end = i;
        break;
      }
    if (end < 0) throw new Error("ZIP 형식의 문서가 아닙니다.");
    const count = view.getUint16(end + 10, true);
    const size = view.getUint32(end + 12, true);
    const start = view.getUint32(end + 16, true);
    if (count === 0xffff || start === 0xffffffff || size === 0xffffffff)
      throw new Error("4GB가 넘는 문서(ZIP64)는 미리볼 수 없습니다.");
    if (start + size > bytes.length)
      throw new Error("문서의 ZIP 목차가 손상되었습니다.");
    const entries = new Map<string, Entry>();
    const decoder = new TextDecoder();
    let at = start;
    for (let n = 0; n < count; n++) {
      if (at + 46 > bytes.length || view.getUint32(at, true) !== 0x02014b50)
        throw new Error("문서의 ZIP 목차가 손상되었습니다.");
      const nameLength = view.getUint16(at + 28, true);
      const extraLength = view.getUint16(at + 30, true);
      const commentLength = view.getUint16(at + 32, true);
      const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
      entries.set(name.replace(/^\/+/, ""), {
        name,
        method: view.getUint16(at + 10, true),
        compressedSize: view.getUint32(at + 20, true),
        size: view.getUint32(at + 24, true),
        offset: view.getUint32(at + 42, true),
      });
      at += 46 + nameLength + extraLength + commentLength;
    }
    return new ZipArchive(bytes, entries);
  }

  names() {
    return [...this.entries.keys()];
  }
  has(name: string) {
    return this.entries.has(name);
  }

  async bytesOf(name: string, limit = ZIP_ENTRY_LIMIT): Promise<Uint8Array> {
    const entry = this.entries.get(name);
    if (!entry) throw new Error(`문서에 ${name}이 없습니다.`);
    if (entry.size > limit)
      throw new Error(`${name}이 너무 커서 미리볼 수 없습니다.`);
    const view = new DataView(this.bytes.buffer, this.bytes.byteOffset);
    const local = entry.offset;
    if (
      local + 30 > this.bytes.length ||
      view.getUint32(local, true) !== 0x04034b50
    )
      throw new Error("문서의 ZIP 항목이 손상되었습니다.");
    const data =
      local +
      30 +
      view.getUint16(local + 26, true) +
      view.getUint16(local + 28, true);
    if (data + entry.compressedSize > this.bytes.length)
      throw new Error("문서의 ZIP 항목이 손상되었습니다.");
    const raw = this.bytes.subarray(data, data + entry.compressedSize);
    if (entry.method === 0) return raw;
    if (entry.method !== 8)
      throw new Error("지원하지 않는 ZIP 압축 방식입니다.");
    const stream = new Blob([raw as BlobPart])
      .stream()
      .pipeThrough(new DecompressionStream("deflate-raw"));
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      // The declared size cannot be trusted; stop a decompression bomb early.
      if (total > Math.min(limit, entry.size + 1024)) {
        await reader.cancel();
        throw new Error(`${name}의 압축을 풀 수 없습니다.`);
      }
      chunks.push(value);
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.length;
    }
    return out;
  }

  async textOf(name: string) {
    return new TextDecoder().decode(await this.bytesOf(name, 32 * 1024 * 1024));
  }
}
