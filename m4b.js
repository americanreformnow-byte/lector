// Reads title, author, cover, voice and chapters out of an audiobook file.
const dec = new TextDecoder();
const kind = (v, p) => String.fromCharCode(v.getUint8(p), v.getUint8(p + 1), v.getUint8(p + 2), v.getUint8(p + 3));

function* boxes(v, start, end) {
  for (let p = start; p + 8 <= end;) {
    let size = v.getUint32(p), head = 8;
    if (size === 1) { size = Number(v.getBigUint64(p + 8)); head = 16; }
    if (size === 0) size = end - p;
    if (size < head || p + size > end) return;
    yield { type: kind(v, p + 4), start: p + head, end: p + size };
    p += size;
  }
}
const find = (v, box, type, skip = 0) => box && [...boxes(v, box.start + skip, box.end)].find(b => b.type === type);

async function moovOf(file) {
  for (let p = 0; p + 16 <= file.size;) {
    const v = new DataView(await file.slice(p, p + 16).arrayBuffer());
    let size = v.getUint32(0);
    const type = kind(v, 4);
    if (size === 1) size = Number(v.getBigUint64(8));
    if (size === 0) size = file.size - p;
    if (size < 8) return null;
    if (type === "moov") return file.slice(p, p + size).arrayBuffer();
    p += size;
  }
  return null;
}

export async function readBook(file) {
  const book = { title: file.name.replace(/\.[^.]+$/, ""), author: "", voice: "", cover: null, chapters: [], duration: 0, pages: [], pageCount: 0, notes: [] };
  const buf = await moovOf(file);
  if (!buf) return book;
  const v = new DataView(buf), moov = { start: 8, end: buf.byteLength };
  const mvhd = find(v, moov, "mvhd");
  if (mvhd) {
    const long = v.getUint8(mvhd.start) === 1;
    const scale = v.getUint32(mvhd.start + (long ? 20 : 12));
    book.duration = (long ? Number(v.getBigUint64(mvhd.start + 24)) : v.getUint32(mvhd.start + 16)) / scale;
  }
  const udta = find(v, moov, "udta"), chpl = find(v, udta, "chpl");
  if (chpl) {
    let p = chpl.start + 8;
    const n = v.getUint8(p++);
    for (let i = 0; i < n && p + 9 <= chpl.end; i++) {
      const start = Number(v.getBigUint64(p)) / 1e7, len = v.getUint8(p + 8);
      book.chapters.push({ start, title: dec.decode(new Uint8Array(buf, p + 9, len)) });
      p += 9 + len;
    }
  }
  const ilst = find(v, find(v, udta, "meta"), "ilst", 0) || find(v, find(v, udta, "meta"), "ilst", 4);
  if (ilst) for (const item of boxes(v, ilst.start, ilst.end)) {
    const data = find(v, item, "data");
    if (!data) continue;
    const bytes = new Uint8Array(buf, data.start + 8, data.end - data.start - 8);
    if (item.type === "\xa9nam") book.title = dec.decode(bytes) || book.title;
    if (item.type === "\xa9ART") book.author = dec.decode(bytes);
    if (item.type === "\xa9cmt") book.voice = (dec.decode(bytes).match(/^Voice (\w+)/) || [])[1] || "";
    if (item.type === "ldes") {                               // "pages 116: 3@0.0 4@31.2 ... notes: 577.5 ..."
      const m = dec.decode(bytes).match(/^pages (\d+): (.*)/s);
      if (m) {
        book.pageCount = +m[1];
        const [pages, notes = ""] = m[2].split("notes:");
        book.notes = notes.trim().split(/\s+/).filter(Boolean).map(Number).filter(isFinite);
        book.pages = pages.trim().split(/\s+/).map(x => x.split("@").map(Number)).filter(x => x.length === 2 && x.every(isFinite));
      }
    }
    if (item.type === "covr") book.cover = new Blob([bytes.slice()], { type: v.getUint32(data.start) === 14 ? "image/png" : "image/jpeg" });
  }
  return book;
}
