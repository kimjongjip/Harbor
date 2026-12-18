import { ZipArchive } from "../pptx/zip";

/**
 * Shared reading for Office Open XML packages (.xlsx, .docx). Parts are parsed
 * with DOMParser as XML only; document text is never parsed as HTML, nothing
 * is fetched, and pictures become blob: URLs.
 */
export type El = Element;
export const R_NS =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
export const kids = (el: El | null | undefined, name: string): El[] =>
  el ? Array.from(el.children).filter((c) => c.localName === name) : [];
export const kid = (el: El | null | undefined, name: string): El | null =>
  el ? Array.from(el.children).find((c) => c.localName === name) || null : null;
export const path = (el: El | null | undefined, ...names: string[]) =>
  names.reduce<El | null>((e, n) => kid(e, n), el || null);
/** Attribute by local name, whatever prefix the producer chose. */
export function attr(el: El | null | undefined, name: string) {
  if (!el) return null;
  const direct = el.getAttribute(name);
  if (direct !== null) return direct;
  for (const a of Array.from(el.attributes))
    if (a.localName === name) return a.value;
  return null;
}
export const num = (value: string | null | undefined, fallback: number) => {
  const n = value === null || value === undefined ? NaN : Number(value);
  return Number.isFinite(n) ? n : fallback;
};
export function relId(el: El | null | undefined, name: string) {
  if (!el) return "";
  return (
    el.getAttributeNS(R_NS, name) ||
    Array.from(el.attributes).find((a) => a.localName === name && a.prefix)
      ?.value ||
    ""
  );
}
export function resolvePart(base: string, target: string) {
  if (target.startsWith("/")) return target.slice(1);
  const parts = base.split("/").filter(Boolean);
  for (const segment of target.split("/")) {
    if (segment === "..") parts.pop();
    else if (segment && segment !== ".") parts.push(segment);
  }
  return parts.join("/");
}
export const directory = (part: string) =>
  part.split("/").slice(0, -1).join("/");
/** A colour attribute that is exactly six hex digits, or nothing. */
export function hex(value: string | null | undefined) {
  if (!value) return undefined;
  const v = value.length === 8 ? value.slice(2) : value;
  return /^[0-9a-f]{6}$/i.test(v) ? `#${v.toLowerCase()}` : undefined;
}
/** A font name safe to place in a CSS font-family list. */
export function fontName(value: string | null | undefined) {
  if (!value) return undefined;
  const clean = value.replace(/[^\p{L}\p{N} _-]/gu, "").trim().slice(0, 64);
  return clean ? `"${clean}"` : undefined;
}

export function parseXml(text: string, name: string) {
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.getElementsByTagName("parsererror").length)
    throw new Error(`${name}을 읽지 못했습니다.`);
  return doc.documentElement;
}

export interface Rel {
  type: string;
  target: string;
  external: boolean;
}
const imageTypes: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  jpe: "image/jpeg",
  gif: "image/gif",
  bmp: "image/bmp",
  webp: "image/webp",
  svg: "image/svg+xml",
  avif: "image/avif",
};

/** Office parts larger than this are not parsed in the window. */
export const PART_LIMIT = 96 * 1024 * 1024;

export class OfficePackage {
  private images = new Map<string, Promise<string | undefined>>();
  private urls: string[] = [];
  private disposed = false;
  constructor(readonly zip: ZipArchive) {}
  static open(buffer: ArrayBuffer | Uint8Array) {
    return new OfficePackage(ZipArchive.open(buffer));
  }
  has(name: string) {
    return this.zip.has(name);
  }
  get closed() {
    return this.disposed;
  }
  async text(name: string, limit = PART_LIMIT) {
    return new TextDecoder().decode(await this.zip.bytesOf(name, limit));
  }
  async xml(name: string, limit = PART_LIMIT) {
    return parseXml(await this.text(name, limit), name);
  }
  async rels(name: string) {
    const rels = new Map<string, Rel>();
    const file = name.split("/").pop()!;
    const relsName = `${directory(name)}/_rels/${file}.rels`.replace(/^\//, "");
    if (this.zip.has(relsName))
      for (const rel of kids(await this.xml(relsName), "Relationship")) {
        const external = rel.getAttribute("TargetMode") === "External";
        const target = rel.getAttribute("Target") || "";
        rels.set(rel.getAttribute("Id") || "", {
          type: rel.getAttribute("Type") || "",
          target: external ? target : resolvePart(directory(name), target),
          external,
        });
      }
    return rels;
  }
  /** The first internal part a relationship of this type points to. */
  related(rels: Map<string, Rel>, type: string) {
    for (const rel of rels.values())
      if (!rel.external && rel.type.endsWith("/" + type) && this.has(rel.target))
        return rel.target;
    return undefined;
  }
  /** A blob: URL for an embedded picture; linked or unsupported ones stay empty. */
  image(target: string): Promise<string | undefined> {
    const mime = imageTypes[target.split(".").pop()?.toLowerCase() || ""];
    if (!mime || !this.has(target)) return Promise.resolve(undefined);
    let pending = this.images.get(target);
    if (!pending) {
      pending = this.zip.bytesOf(target).then(
        (bytes) => {
          if (this.disposed) return undefined;
          const url = URL.createObjectURL(
            new Blob([bytes as BlobPart], { type: mime }),
          );
          this.urls.push(url);
          return url;
        },
        () => undefined,
      );
      this.images.set(target, pending);
    }
    return pending;
  }
  dispose() {
    this.disposed = true;
    for (const url of this.urls) URL.revokeObjectURL(url);
    this.urls = [];
  }
}

/** Reads a file the server serves for download, as bytes. */
export async function readOfficeFile(url: string, signal: AbortSignal) {
  const response = await fetch(url, {
    signal,
    cache: "no-store",
    referrerPolicy: "no-referrer",
  });
  if (!response.ok) {
    const body = await response.json().catch(() => undefined);
    throw new Error(
      body?.error || `파일을 받지 못했습니다 (${response.status}).`,
    );
  }
  return response.arrayBuffer();
}
