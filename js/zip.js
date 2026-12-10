// ZIP ファイルの作成（無圧縮）と読み取り。外部ライブラリは使わない。
// ・作成：写真の書き出し用。JPEG はもともと圧縮済みなので「無圧縮で束ねる」だけで十分。
// ・読み取り：Excel(.xlsx) の中身（xlsx の正体は ZIP）を取り出すために使う。

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(d) {
  const year = Math.min(2107, Math.max(1980, d.getFullYear()));
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

const isBlob = (x) => typeof Blob !== 'undefined' && x instanceof Blob;

async function toBytes(data) {
  if (data instanceof Uint8Array) return data;
  if (typeof data === 'string') return new TextEncoder().encode(data);
  if (isBlob(data)) return new Uint8Array(await data.arrayBuffer());
  throw new Error('ZIP_BAD_DATA');
}

/**
 * ZIP を作る。
 * @param {{name: string, data: Blob|Uint8Array|string, date?: Date}[]} files
 * @param {(done: number, total: number) => void} [onProgress]
 * @returns {Promise<Blob>}
 */
export async function createZip(files, onProgress) {
  const enc = new TextEncoder();
  const body = [];
  const central = [];
  let offset = 0;

  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    const bytes = await toBytes(f.data);
    const crc = crc32(bytes);
    const name = enc.encode(f.name);
    const { time, date } = dosDateTime(f.date || new Date());
    const size = bytes.length;
    const FLAG_UTF8 = 0x0800; // ファイル名が UTF-8（日本語名）であることを示す

    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, FLAG_UTF8, true);
    local.setUint16(8, 0, true); // 0 = 無圧縮
    local.setUint16(10, time, true);
    local.setUint16(12, date, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, size, true);
    local.setUint32(22, size, true);
    local.setUint16(26, name.length, true);
    local.setUint16(28, 0, true);
    // Blob はそのまま渡す（メモリに二重に持たないため）
    body.push(local.buffer, name, isBlob(f.data) ? f.data : bytes);

    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(4, 20, true);
    c.setUint16(6, 20, true);
    c.setUint16(8, FLAG_UTF8, true);
    c.setUint16(10, 0, true);
    c.setUint16(12, time, true);
    c.setUint16(14, date, true);
    c.setUint32(16, crc, true);
    c.setUint32(20, size, true);
    c.setUint32(24, size, true);
    c.setUint16(28, name.length, true);
    c.setUint32(42, offset, true);
    central.push(c.buffer, name);

    offset += 30 + name.length + size;
    if (offset > 0xffffffff) throw new Error('ZIP_TOO_LARGE');
    if (onProgress) onProgress(i + 1, files.length);
  }

  const cdSize = central.reduce((s, p) => s + p.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...body, ...central, end.buffer], { type: 'application/zip' });
}

async function inflateRaw(raw) {
  if (typeof DecompressionStream === 'undefined') throw new Error('NO_DECOMPRESSION');
  const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * ZIP を読む（xlsx 用）。
 * @param {ArrayBuffer} buffer
 */
export function readZip(buffer) {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  let eocd = -1;
  const stop = Math.max(0, bytes.length - 22 - 65535);
  for (let i = bytes.length - 22; i >= stop; i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('NOT_ZIP');

  const count = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  const dec = new TextDecoder();
  const entries = new Map();
  for (let i = 0; i < count; i++) {
    if (view.getUint32(p, true) !== 0x02014b50) throw new Error('BAD_ZIP');
    const method = view.getUint16(p + 10, true);
    const compSize = view.getUint32(p + 20, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const localOff = view.getUint32(p + 42, true);
    const name = dec.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    entries.set(name, { method, compSize, localOff });
    p += 46 + nameLen + extraLen + commentLen;
  }

  async function getBytes(name) {
    const e = entries.get(name);
    if (!e) return null;
    const lo = e.localOff;
    const start = lo + 30 + view.getUint16(lo + 26, true) + view.getUint16(lo + 28, true);
    const raw = bytes.slice(start, start + e.compSize);
    if (e.method === 0) return raw;
    if (e.method === 8) return inflateRaw(raw);
    throw new Error('UNSUPPORTED_ZIP_METHOD');
  }

  return {
    names: [...entries.keys()],
    has: (name) => entries.has(name),
    bytes: getBytes,
    async text(name) {
      const b = await getBytes(name);
      return b ? dec.decode(b) : null;
    },
  };
}
