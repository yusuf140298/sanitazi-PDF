// ZIP STORE preserves the bytes of PDFs, whose images are already compressed.
const encoder = new TextEncoder();
const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
export function safeSegment(name) {
  let value = String(name).replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, "_")
    .slice(0, 140).replace(/[. ]+$/g, "");
  if (!value) value = "dokumen";
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value)) value = "_" + value;
  return value;
}
export const pdfName = name => safeSegment(name.replace(/\.pdf$/i, "")) + ".pdf";
export const downloadable = result => Boolean(result.blob) && ["pass", "review"].includes(result.status);
export function folderEntries(results) {
  const used = new Set();
  return results.filter(downloadable).map(result => {
    const segments = result.relativePath.split("/");
    segments.pop();
    const parent = segments.map(safeSegment).join("/");
    const filename = pdfName(result.name);
    let name = parent + "/" + filename, index = 2;
    while (used.has(name.toLowerCase())) {
      name = parent + "/" + filename.replace(/\.pdf$/i, "") + " (" + index++ + ").pdf";
    }
    used.add(name.toLowerCase());
    return { name, blob: result.blob };
  });
}
export async function createZip(entries) {
  if (!entries.length) throw Error("Belum ada PDF yang dapat diunduh.");
  if (entries.length > 65535) throw Error("Terlalu banyak file untuk arsip ZIP.");
  const parts = [], central = [];
  let offset = 0, centralSize = 0;
  const now = new Date(), year = Math.max(1980, Math.min(2107, now.getFullYear()));
  const date = ((year - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    if (!entry.name || entry.name.startsWith("/") || entry.name.includes("\\") || entry.name.split("/").some(p => !p || p === "." || p === "..") || name.length > 65535) {
      throw Error("Nama file dalam ZIP tidak valid.");
    }
    const bytes = new Uint8Array(await entry.blob.arrayBuffer()), size = bytes.length;
    if (offset + 30 + name.length + size > 0xffffffff) throw Error("Ukuran arsip melebihi batas ZIP.");
    const crc = crc32(bytes);
    const local = new Uint8Array(30), l = new DataView(local.buffer);
    l.setUint32(0, 0x04034b50, true); l.setUint16(4, 20, true); l.setUint16(6, 0x800, true);
    l.setUint16(10, time, true); l.setUint16(12, date, true); l.setUint32(14, crc, true);
    l.setUint32(18, size, true); l.setUint32(22, size, true); l.setUint16(26, name.length, true);
    parts.push(local, name, entry.blob);
    const header = new Uint8Array(46), h = new DataView(header.buffer);
    h.setUint32(0, 0x02014b50, true); h.setUint16(4, 20, true); h.setUint16(6, 20, true); h.setUint16(8, 0x800, true);
    h.setUint16(12, time, true); h.setUint16(14, date, true); h.setUint32(16, crc, true);
    h.setUint32(20, size, true); h.setUint32(24, size, true); h.setUint16(28, name.length, true); h.setUint32(42, offset, true);
    central.push(header, name); centralSize += header.length + name.length; offset += local.length + name.length + size;
  }
  if (offset + centralSize + 22 > 0xffffffff) throw Error("Ukuran arsip melebihi batas ZIP.");
  const end = new Uint8Array(22), e = new DataView(end.buffer);
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, entries.length, true); e.setUint16(10, entries.length, true);
  e.setUint32(12, centralSize, true); e.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end], { type: "application/zip" });
}
