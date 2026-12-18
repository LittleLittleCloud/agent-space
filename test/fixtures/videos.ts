/** Tiny MP4 and WebM files built box by box, for video tests. */

export const ascii = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));

export function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export function u32(...values: number[]) {
  const out = new Uint8Array(values.length * 4);
  values.forEach((v, i) => new DataView(out.buffer).setInt32(i * 4, v | 0));
  return out;
}

export function box(type: string, ...content: Uint8Array[]) {
  const body = concat(...content);
  const out = concat(new Uint8Array(4), ascii(type), body);
  new DataView(out.buffer).setUint32(0, out.length);
  return out;
}

export type Mp4Options = {
  brands?: string[];
  handler?: string;
  width?: number;
  height?: number;
  /** A phone held upright: landscape frames and a 90° rotation. */
  upright?: boolean;
  durationMs?: number;
  created?: Date | null;
  mdatBytes?: number;
  moovFirst?: boolean;
};

export function mp4(options: Mp4Options = {}) {
  const { brands = ["isom", "isom", "mp42"], handler = "vide", width = 1920, height = 1080, upright = false, durationMs = 12_500, created = new Date("2026-11-20T02:31:05Z") } = options;
  const ftyp = box("ftyp", ascii(brands[0]!), u32(0), ...brands.slice(1).map(ascii));
  const qtSeconds = created ? Math.floor(created.getTime() / 1000) + 2_082_844_800 : 0;
  const mvhd = box("mvhd", u32(0, qtSeconds, qtSeconds, 1000, durationMs), new Uint8Array(80));
  const matrix = upright ? [0, 0x10000, 0, -0x10000, 0, 0, 0, 0, 0x40000000] : [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000];
  const tkhd = box("tkhd", u32(0, 0, 0, 1, 0, durationMs, 0, 0, 0, 0), u32(...matrix), u32(width * 65536, height * 65536));
  const hdlr = box("hdlr", u32(0, 0), ascii(handler), new Uint8Array(13));
  const moov = box("moov", mvhd, box("trak", tkhd, box("mdia", hdlr)));
  const mdat = box("mdat", new Uint8Array(options.mdatBytes ?? 64).fill(7));
  return options.moovFirst ? concat(ftyp, moov, mdat) : concat(ftyp, mdat, moov);
}

export const webm = (codec: string) => concat(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]), new Uint8Array(20), ascii("webm"), new Uint8Array(30), ascii(codec), new Uint8Array(40));
