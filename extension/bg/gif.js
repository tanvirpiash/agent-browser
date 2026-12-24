// Minimal animated GIF89a encoder (median-cut palette per frame + LZW).
// encodeGif([{ rgba: Uint8ClampedArray, delay: ms }], width, height, quality) -> Uint8Array

function medianCut(rgba, step, maxColors = 256) {
  // sample pixels (5 bits per channel) and count them
  const counts = new Map();
  for (let i = 0; i < rgba.length; i += 4 * step) {
    const k = ((rgba[i] >> 3) << 10) | ((rgba[i + 1] >> 3) << 5) | (rgba[i + 2] >> 3);
    counts.set(k, (counts.get(k) || 0) + 1);
  }
  const pts = [...counts].map(([k, n]) => [((k >> 10) & 31) * 8 + 4, ((k >> 5) & 31) * 8 + 4, (k & 31) * 8 + 4, n]);
  let boxes = [pts];
  while (boxes.length < maxColors) {
    // split the box with the widest channel range (weighted by size)
    let bi = -1, best = -1, bc = 0;
    boxes.forEach((b, i) => {
      if (b.length < 2) return;
      for (let c = 0; c < 3; c++) {
        let lo = 255, hi = 0;
        for (const p of b) { if (p[c] < lo) lo = p[c]; if (p[c] > hi) hi = p[c]; }
        const score = (hi - lo) * Math.sqrt(b.length);
        if (score > best) { best = score; bi = i; bc = c; }
      }
    });
    if (bi < 0 || best <= 0) break;
    const b = boxes[bi].sort((p, q) => p[bc] - q[bc]);
    let total = 0;
    for (const p of b) total += p[3];
    let acc = 0, cut = 1;
    for (let i = 0; i < b.length - 1; i++) {
      acc += b[i][3];
      if (acc >= total / 2) { cut = i + 1; break; }
    }
    boxes.splice(bi, 1, b.slice(0, cut), b.slice(cut));
  }
  return boxes.filter((b) => b.length).map((b) => {
    let r = 0, g = 0, bl = 0, n = 0;
    for (const p of b) { r += p[0] * p[3]; g += p[1] * p[3]; bl += p[2] * p[3]; n += p[3]; }
    return [Math.round(r / n), Math.round(g / n), Math.round(bl / n)];
  });
}

function indexPixels(rgba, palette) {
  const out = new Uint8Array(rgba.length / 4);
  const cache = new Map();
  for (let i = 0, j = 0; i < rgba.length; i += 4, j++) {
    const k = ((rgba[i] >> 2) << 12) | ((rgba[i + 1] >> 2) << 6) | (rgba[i + 2] >> 2);
    let idx = cache.get(k);
    if (idx === undefined) {
      let bd = Infinity;
      idx = 0;
      for (let p = 0; p < palette.length; p++) {
        const c = palette[p];
        const dr = c[0] - rgba[i], dg = c[1] - rgba[i + 1], db = c[2] - rgba[i + 2];
        const d = dr * dr * 2 + dg * dg * 4 + db * db * 3;
        if (d < bd) { bd = d; idx = p; }
      }
      cache.set(k, idx);
    }
    out[j] = idx;
  }
  return out;
}

function lzw(indices, minCode, out) {
  const clear = 1 << minCode, eoi = clear + 1;
  let codeSize = minCode + 1, next = eoi + 1;
  let dict = new Map();
  let cur = 0, curBits = 0;
  const block = [];
  const emit = (code) => {
    cur |= code << curBits;
    curBits += codeSize;
    while (curBits >= 8) {
      block.push(cur & 255);
      cur >>>= 8;
      curBits -= 8;
    }
  };
  emit(clear);
  let prefix = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i];
    const key = prefix * 4096 + k;
    const hit = dict.get(key);
    if (hit !== undefined) { prefix = hit; continue; }
    emit(prefix);
    if (next < 4096) {
      dict.set(key, next++);
      if (next > 1 << codeSize && codeSize < 12) codeSize++;
    } else {
      emit(clear);
      dict = new Map();
      codeSize = minCode + 1;
      next = eoi + 1;
    }
    prefix = k;
  }
  emit(prefix);
  emit(eoi);
  if (curBits > 0) block.push(cur & 255);
  out.push(minCode);
  for (let i = 0; i < block.length; i += 255) {
    const n = Math.min(255, block.length - i);
    out.push(n);
    for (let j = 0; j < n; j++) out.push(block[i + j]);
  }
  out.push(0);
}

export function encodeGif(frames, width, height, quality = 10) {
  const out = [];
  const str = (s) => { for (const ch of s) out.push(ch.charCodeAt(0)); };
  const u16 = (n) => out.push(n & 255, (n >> 8) & 255);
  str("GIF89a");
  u16(width);
  u16(height);
  out.push(0x00, 0, 0); // no global color table
  // loop forever
  out.push(0x21, 0xff, 11);
  str("NETSCAPE2.0");
  out.push(3, 1, 0, 0, 0);
  const step = Math.max(1, Math.min(30, Math.round(quality)));
  for (const f of frames) {
    const palette = medianCut(f.rgba, step);
    while (palette.length < 2) palette.push([0, 0, 0]);
    let bits = 1;
    while (1 << bits < palette.length) bits++;
    const size = 1 << bits;
    const idx = indexPixels(f.rgba, palette);
    // graphic control extension (delay in 1/100 s)
    out.push(0x21, 0xf9, 4, 0x00);
    u16(Math.round((f.delay || 1000) / 10));
    out.push(0, 0);
    // image descriptor with local color table
    out.push(0x2c);
    u16(0); u16(0); u16(width); u16(height);
    out.push(0x80 | (bits - 1));
    for (let i = 0; i < size; i++) {
      const c = palette[i] || [0, 0, 0];
      out.push(c[0], c[1], c[2]);
    }
    lzw(idx, Math.max(2, bits), out);
  }
  out.push(0x3b);
  return new Uint8Array(out);
}
