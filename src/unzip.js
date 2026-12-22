/**
 * Minimal, dependency-free ZIP reader with a raw DEFLATE decoder (RFC 1951).
 * Supports "stored" (0) and "deflate" (8) entries, checks CRC-32.
 * Not supported: encryption, ZIP64, multi-disk archives.
 * Works in browsers and Node.js 18+ (synchronous, no streams).
 */

export class ZipError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'ZipError';
    this.code = code;
  }
}

// ---------------------------------------------------------------- CRC-32
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// ---------------------------------------------------------------- inflate
const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

/** Canonical Huffman table: counts per code length + symbols sorted by (length, symbol). */
function buildTree(lengths) {
  const counts = new Uint16Array(16);
  const offs = new Uint16Array(16);
  for (let i = 0; i < lengths.length; i++) counts[lengths[i]]++;
  counts[0] = 0;
  for (let i = 0, sum = 0; i < 16; i++) { offs[i] = sum; sum += counts[i]; }
  const symbols = new Uint16Array(lengths.length);
  for (let i = 0; i < lengths.length; i++) if (lengths[i]) symbols[offs[lengths[i]]++] = i;
  return { counts, symbols };
}

const FIXED = (() => {
  const lit = new Uint8Array(288);
  for (let i = 0; i < 144; i++) lit[i] = 8;
  for (let i = 144; i < 256; i++) lit[i] = 9;
  for (let i = 256; i < 280; i++) lit[i] = 7;
  for (let i = 280; i < 288; i++) lit[i] = 8;
  return { lit: buildTree(lit), dist: buildTree(new Uint8Array(30).fill(5)) };
})();

/**
 * Decompresses raw DEFLATE data.
 * @param {Uint8Array} src
 * @param {number} [sizeHint] expected output size (optional)
 * @param {number} [maxSize] throw if output grows beyond this
 * @returns {Uint8Array}
 */
export function inflateRaw(src, sizeHint, maxSize) {
  let pos = 0, bitBuf = 0, bitCnt = 0;
  let out = new Uint8Array(Math.max(1024, sizeHint || src.length * 4));
  let o = 0;
  const limit = maxSize || Infinity;

  const bad = (m) => new ZipError('inflate', 'Corrupt deflate data: ' + m);
  function bit() {
    if (bitCnt === 0) {
      if (pos >= src.length) throw bad('unexpected end');
      bitBuf = src[pos++];
      bitCnt = 8;
    }
    const b = bitBuf & 1;
    bitBuf >>>= 1;
    bitCnt--;
    return b;
  }
  function bits(n) {
    let v = 0;
    for (let i = 0; i < n; i++) v |= bit() << i;
    return v;
  }
  function sym(t) {
    let sum = 0, cur = 0, len = 0;
    do {
      cur = 2 * cur + bit();
      if (++len > 15) throw bad('invalid Huffman code');
      sum += t.counts[len];
      cur -= t.counts[len];
    } while (cur >= 0);
    return t.symbols[sum + cur];
  }
  function ensure(n) {
    if (o + n <= out.length) return;
    if (o + n > limit) throw new ZipError('too-big', 'Uncompressed data is larger than the allowed limit');
    let size = out.length * 2;
    while (size < o + n) size *= 2;
    const next = new Uint8Array(size);
    next.set(out.subarray(0, o));
    out = next;
  }

  let last = 0;
  while (!last) {
    last = bit();
    const type = bits(2);
    if (type === 0) {
      bitBuf = 0; bitCnt = 0; // align to byte boundary
      if (pos + 4 > src.length) throw bad('unexpected end');
      const len = src[pos] | (src[pos + 1] << 8);
      const nlen = src[pos + 2] | (src[pos + 3] << 8);
      pos += 4;
      if ((len ^ 0xffff) !== nlen) throw bad('stored block length mismatch');
      if (pos + len > src.length) throw bad('unexpected end');
      ensure(len);
      out.set(src.subarray(pos, pos + len), o);
      o += len;
      pos += len;
      continue;
    }
    let lt, dt;
    if (type === 1) {
      lt = FIXED.lit;
      dt = FIXED.dist;
    } else if (type === 2) {
      const hlit = bits(5) + 257, hdist = bits(5) + 1, hclen = bits(4) + 4;
      const clLens = new Uint8Array(19);
      for (let i = 0; i < hclen; i++) clLens[CL_ORDER[i]] = bits(3);
      const clt = buildTree(clLens);
      const lens = new Uint8Array(hlit + hdist);
      for (let i = 0; i < hlit + hdist;) {
        const s = sym(clt);
        if (s < 16) { lens[i++] = s; continue; }
        let rep, val = 0;
        if (s === 16) {
          if (i === 0) throw bad('repeat without previous length');
          val = lens[i - 1];
          rep = 3 + bits(2);
        } else if (s === 17) rep = 3 + bits(3);
        else rep = 11 + bits(7);
        if (i + rep > hlit + hdist) throw bad('too many code lengths');
        while (rep--) lens[i++] = val;
      }
      lt = buildTree(lens.subarray(0, hlit));
      dt = buildTree(lens.subarray(hlit));
    } else {
      throw bad('invalid block type');
    }
    for (;;) {
      const s = sym(lt);
      if (s < 256) {
        ensure(1);
        out[o++] = s;
      } else if (s === 256) {
        break;
      } else {
        const li = s - 257;
        if (li >= 29) throw bad('invalid length symbol');
        const len = LEN_BASE[li] + bits(LEN_EXTRA[li]);
        const di = sym(dt);
        if (di >= 30) throw bad('invalid distance symbol');
        const dist = DIST_BASE[di] + bits(DIST_EXTRA[di]);
        if (dist > o) throw bad('distance too far back');
        ensure(len);
        for (let k = 0; k < len; k++, o++) out[o] = out[o - dist];
      }
    }
  }
  return out.slice(0, o);
}

// ---------------------------------------------------------------- ZIP
const u16 = (b, i) => b[i] | (b[i + 1] << 8);
const u32 = (b, i) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;

function decodeName(bytes, utf8Flag) {
  try {
    return new TextDecoder('utf-8', { fatal: !utf8Flag }).decode(bytes);
  } catch (_) {
    return new TextDecoder('latin1').decode(bytes);
  }
}

export function isZip(bytes) {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 3 || bytes[2] === 5) && (bytes[3] === 4 || bytes[3] === 6);
}

/**
 * Lists and extracts ZIP entries.
 * @param {Uint8Array} bytes
 * @param {{filter?: (name: string) => boolean, maxEntries?: number, maxTotalSize?: number}} [opts]
 * @returns {{name: string, data: Uint8Array}[]} files in archive order (directories skipped)
 */
export function unzip(bytes, opts = {}) {
  const maxEntries = opts.maxEntries || 10000;
  const maxTotal = opts.maxTotalSize || 512 * 1024 * 1024;
  // End of central directory record: search backwards (comment may follow it)
  let eocd = -1;
  for (let i = bytes.length - 22; i >= 0 && i >= bytes.length - 22 - 65535; i--) {
    if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 5 && bytes[i + 3] === 6) { eocd = i; break; }
  }
  if (eocd < 0) throw new ZipError('not-zip', 'Not a ZIP archive (end of central directory not found)');
  const count = u16(bytes, eocd + 10);
  let p = u32(bytes, eocd + 16);
  if (count === 0xffff || p === 0xffffffff) throw new ZipError('zip64', 'ZIP64 archives are not supported');
  if (count > maxEntries) throw new ZipError('too-many', 'Too many entries in the archive');
  const out = [];
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (p + 46 > bytes.length || u32(bytes, p) !== 0x02014b50) throw new ZipError('corrupt', 'Corrupt ZIP central directory');
    const flags = u16(bytes, p + 8);
    const method = u16(bytes, p + 10);
    const crc = u32(bytes, p + 16);
    const compSize = u32(bytes, p + 20);
    const size = u32(bytes, p + 24);
    const nameLen = u16(bytes, p + 28);
    const extraLen = u16(bytes, p + 30);
    const commentLen = u16(bytes, p + 32);
    const local = u32(bytes, p + 42);
    const name = decodeName(bytes.subarray(p + 46, p + 46 + nameLen), (flags & 0x800) !== 0);
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) continue;
    if (opts.filter && !opts.filter(name)) continue;
    if (flags & 1) throw new ZipError('encrypted', 'Encrypted ZIP entries are not supported: ' + name);
    if (compSize === 0xffffffff || size === 0xffffffff || local === 0xffffffff) throw new ZipError('zip64', 'ZIP64 archives are not supported');
    total += size;
    if (total > maxTotal) throw new ZipError('too-big', 'Archive is too large when uncompressed');
    if (local + 30 > bytes.length || u32(bytes, local) !== 0x04034b50) throw new ZipError('corrupt', 'Corrupt ZIP local header: ' + name);
    const start = local + 30 + u16(bytes, local + 26) + u16(bytes, local + 28);
    if (start + compSize > bytes.length) throw new ZipError('corrupt', 'ZIP entry is truncated: ' + name);
    const raw = bytes.subarray(start, start + compSize);
    let data;
    if (method === 0) data = raw.slice();
    else if (method === 8) data = inflateRaw(raw, size, maxTotal);
    else throw new ZipError('method', 'Unsupported ZIP compression method ' + method + ': ' + name);
    if (data.length !== size || crc32(data) !== crc) throw new ZipError('crc', 'ZIP entry is damaged (CRC mismatch): ' + name);
    out.push({ name, data });
  }
  return out;
}
