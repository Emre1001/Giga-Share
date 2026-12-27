// Finds the object in a picture without any downloaded model: it learns which colours are object and which
// are background, then cuts along the strongest edges (a minimal cut on the pixel grid), a few times over.

interface Point { x: number; y: number }

const binOf = (px: Uint8ClampedArray, i: number) => ((px[i * 4] >> 4) << 8) | ((px[i * 4 + 1] >> 4) << 4) | (px[i * 4 + 2] >> 4);

/** What it costs to say a colour belongs to the marked pixels: rare colours cost much. */
function costs(bins: Int32Array, marked: (i: number) => boolean): Float32Array {
  let h = new Float32Array(4096), total = 0;
  for (let i = 0; i < bins.length; i++) if (marked(i)) { h[bins[i]]++; total++; }
  // Neighbouring shades count too, so that noise does not decide.
  for (const step of [1, 16, 256]) {
    const next = new Float32Array(4096);
    for (let b = 0; b < 4096; b++) {
      const at = Math.floor(b / step) % 16;
      next[b] = h[b] * 0.5 + (at > 0 ? h[b - step] * 0.25 : h[b] * 0.25) + (at < 15 ? h[b + step] * 0.25 : h[b] * 0.25);
    }
    h = next;
  }
  return h.map(v => -Math.log((v + 0.02) / (total + 0.02 * 4096)));
}

const DX = [1, -1, 0, 0, 1, -1, 1, -1];
const DY = [0, 0, 1, -1, 1, -1, -1, 1];

/** Dinic's maximal flow on the pixel grid; returns which pixels stay on the object's side. */
function minCut(w: number, h: number, cap: Int32Array, term: Int32Array): Uint8Array {
  const n = w * h;
  const next = (p: number, k: number) => {
    const x = (p % w) + DX[k], y = Math.floor(p / w) + DY[k];
    return x < 0 || y < 0 || x >= w || y >= h ? -1 : y * w + x;
  };
  const dist = new Int32Array(n), queue = new Int32Array(n), arc = new Uint8Array(n), path = new Int32Array(n + 1);
  for (;;) {
    // Distances to the background side.
    dist.fill(-1);
    let head = 0, tail = 0, reaches = false;
    for (let p = 0; p < n; p++) if (term[p] < 0) { dist[p] = 0; queue[tail++] = p; }
    while (head < tail) {
      const q = queue[head++];
      for (let k = 0; k < 8; k++) {
        const p = next(q, k);
        if (p < 0 || dist[p] >= 0 || cap[p * 8 + (k ^ 1)] <= 0) continue;
        dist[p] = dist[q] + 1;
        if (term[p] > 0) reaches = true;
        queue[tail++] = p;
      }
    }
    if (!reaches) break;
    arc.fill(0);
    for (let s = 0; s < n; s++) {
      while (term[s] > 0 && dist[s] >= 0) {
        let depth = 0;
        path[0] = s;
        let p = s;
        while (term[p] >= 0) {
          let q = -1;
          for (; arc[p] < 8; arc[p]++) {
            const c = next(p, arc[p]);
            if (c >= 0 && cap[p * 8 + arc[p]] > 0 && dist[c] === dist[p] - 1) { q = c; break; }
          }
          if (q >= 0) { path[++depth] = q; p = q; continue; }
          dist[p] = -1;
          if (!depth) break;
          p = path[--depth];
          arc[p]++;
        }
        if (dist[s] < 0) break;
        let f = Math.min(term[s], -term[p]);
        for (let i = 0; i < depth; i++) f = Math.min(f, cap[path[i] * 8 + arc[path[i]]]);
        for (let i = 0; i < depth; i++) {
          const a = path[i];
          cap[a * 8 + arc[a]] -= f;
          cap[path[i + 1] * 8 + (arc[a] ^ 1)] += f;
        }
        term[s] -= f;
        term[p] += f;
      }
    }
  }
  const side = new Uint8Array(n);
  let head = 0, tail = 0;
  for (let p = 0; p < n; p++) if (term[p] > 0) { side[p] = 1; queue[tail++] = p; }
  while (head < tail) {
    const p = queue[head++];
    for (let k = 0; k < 8; k++) {
      const q = next(p, k);
      if (q >= 0 && !side[q] && cap[p * 8 + k] > 0) { side[q] = 1; queue[tail++] = q; }
    }
  }
  return side;
}

/** Drops specks and closes pinholes. */
function tidy(mask: Uint8Array, w: number, h: number) {
  const n = w * h, label = new Int32Array(n), queue = new Int32Array(n);
  const parts: { on: number; size: number; edge: boolean }[] = [{ on: 0, size: 0, edge: false }];
  for (let s = 0; s < n; s++) {
    if (label[s]) continue;
    const id = parts.length, part = { on: mask[s], size: 0, edge: false };
    let head = 0, tail = 0;
    label[s] = id;
    queue[tail++] = s;
    while (head < tail) {
      const p = queue[head++], x = p % w, y = Math.floor(p / w);
      part.size++;
      if (!x || !y || x === w - 1 || y === h - 1) part.edge = true;
      for (const q of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, y > 0 ? p - w : -1, y < h - 1 ? p + w : -1]) {
        if (q >= 0 && !label[q] && mask[q] === part.on) { label[q] = id; queue[tail++] = q; }
      }
    }
    parts.push(part);
  }
  const biggest = Math.max(0, ...parts.filter(p => p.on).map(p => p.size));
  for (let i = 0; i < n; i++) {
    const p = parts[label[i]];
    if (p.on && p.size < biggest * 0.08) mask[i] = 0;
    else if (!p.on && !p.edge && p.size < n * 0.006) mask[i] = 1;
  }
}

/**
 * The object's pixels (1) in a small picture. With `inside`, everything outside it is background for sure;
 * without, the top and sides are taken as background and the middle as the likely object (people and things
 * often stand on the lower edge).
 * `bias` above 0 removes more, below 0 keeps more.
 */
export function cutOut(px: Uint8ClampedArray, w: number, h: number, inside: Uint8Array | null, bias = 0): Uint8Array {
  const n = w * h;
  const bins = new Int32Array(n);
  for (let i = 0; i < n; i++) bins[i] = binOf(px, i);
  // How far from the middle: 0 in the centre, 1 at the edge; sideways and upwards apart.
  const side = (i: number) => Math.abs(((i % w) + 0.5) / w - 0.5) * 2;
  const up = (i: number) => (0.5 - (Math.floor(i / w) + 0.5) / h) * 2;
  const out = (i: number) => Math.max(side(i), Math.abs(up(i)));
  // The rim just inside a rough outline is mostly background still.
  const rim = inside ? ring(inside, w, h, Math.round(Math.min(w, h) * 0.08)) : null;

  let sum = 0, count = 0;
  const gap = (i: number, j: number) => (px[i * 4] - px[j * 4]) ** 2 + (px[i * 4 + 1] - px[j * 4 + 1]) ** 2 + (px[i * 4 + 2] - px[j * 4 + 2]) ** 2;
  for (let i = 0; i < n; i++) {
    if (i % w < w - 1) { sum += gap(i, i + 1); count++; }
    if (i + w < n) { sum += gap(i, i + w); count++; }
  }
  const beta = 1 / (2 * Math.max(sum / Math.max(1, count), 30));
  const edges = new Int32Array(n * 8);
  for (let p = 0; p < n; p++) {
    for (let k = 0; k < 8; k++) {
      const x = (p % w) + DX[k], y = Math.floor(p / w) + DY[k];
      if (x < 0 || y < 0 || x >= w || y >= h) continue;
      // Cutting between like colours is dear, along a real edge cheap.
      edges[p * 8 + k] = Math.round((100 * (0.25 + 3.2 * Math.exp(-beta * gap(p, y * w + x)))) / (k < 4 ? 1 : 1.414));
    }
  }

  const border = (i: number) => (inside ? !inside[i] : side(i) > 0.97 || up(i) > 0.97);
  let calm = calmBack(px, w, h, border, inside ? 0.25 : 0);
  // Where that would swallow almost the whole middle, the object has no clear edge: do not rely on it.
  let middle = 0, swallowed = 0;
  for (let i = 0; i < n; i++) if (inside ? inside[i] : out(i) < 0.62) { middle++; swallowed += calm[i]; }
  if (swallowed > middle * 0.85) calm = new Uint8Array(n);

  let mask = new Uint8Array(n);
  let isObject = (i: number) => !calm[i] && (inside ? !!inside[i] && !rim![i] : out(i) < 0.62);
  let isBack = (i: number) => !!calm[i] || (inside ? !inside[i] || !!rim![i] : side(i) > 0.9 || up(i) > 0.9);
  for (let round = 0; round < 5; round++) {
    const object = costs(bins, isObject), back = costs(bins, isBack);
    const term = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      if (inside && !inside[i]) { term[i] = -1_000_000; continue; }
      const asObject = object[bins[i]] + bias + calm[i] * 3 + (inside ? 0 : Math.max(0, side(i) - 0.82, up(i) - 0.82) * 14);
      term[i] = Math.round(100 * (back[bins[i]] - asObject));
    }
    const next = minCut(w, h, edges.slice(), term);
    let changed = 0;
    for (let i = 0; i < n; i++) if (next[i] !== mask[i]) changed++;
    mask = next;
    if (changed < n * 0.002) break;
    const found = mask.reduce((a, b) => a + b, 0);
    if (!found || found === n) break;
    isObject = i => !!mask[i];
    isBack = i => !mask[i];
  }
  tidy(mask, w, h);
  return mask;
}

/** The pixels of `inside` at most `width` steps from its outline. */
function ring(inside: Uint8Array, w: number, h: number, width: number): Uint8Array {
  let edge = inside;
  const out = new Uint8Array(w * h);
  for (let step = 0; step < width; step++) {
    const next = edge.slice();
    for (let i = 0; i < w * h; i++) {
      if (!edge[i]) continue;
      const x = i % w;
      if ((x > 0 && !edge[i - 1]) || (x < w - 1 && !edge[i + 1]) || (i >= w && !edge[i - w]) || (i < w * (h - 1) && !edge[i + w])) { next[i] = 0; out[i] = 1; }
    }
    edge = next;
  }
  return out;
}

/**
 * The pixels of calm surfaces that belong to the background: walls, skies, soft gradients. The picture is split
 * where an edge is visible (what counts as one follows its own noise); a part is background when more than
 * `share` of it lies on `back` pixels, so an object sticking out of a rough outline does not count.
 */
function calmBack(px: Uint8ClampedArray, w: number, h: number, back: (i: number) => boolean, share: number): Uint8Array {
  const n = w * h;
  const soft = [0, 1, 2].map(c => blur(blur(Float32Array.from({ length: n }, (_, i) => px[i * 4 + c]), w, h, 1), w, h, 1));
  const step = (a: number, b: number) => Math.hypot(soft[0][a] - soft[0][b], soft[1][a] - soft[1][b], soft[2][a] - soft[2][b]);
  const sample: number[] = [];
  for (let i = 0; i < n - w; i += 7) sample.push(step(i, i + 1), step(i, i + w));
  sample.sort((a, b) => a - b);
  const limit = Math.min(9, Math.max(3.2, sample[sample.length >> 1] * 1.8));
  const got = new Uint8Array(n), seen = new Uint8Array(n), queue = new Int32Array(n);
  for (let s = 0; s < n; s++) {
    if (seen[s]) continue;
    let head = 0, tail = 0, onBack = 0;
    seen[s] = 1;
    queue[tail++] = s;
    while (head < tail) {
      const p = queue[head++], x = p % w;
      if (back(p)) onBack++;
      for (const q of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w]) {
        if (q >= 0 && q < n && !seen[q] && step(p, q) < limit) { seen[q] = 1; queue[tail++] = q; }
      }
    }
    if (onBack > 0 && onBack >= tail * share) for (let i = 0; i < tail; i++) got[queue[i]] = 1;
  }
  return got;
}

/** Whether the picture's edge is one flat colour, as with logos and drawings. */
export function flatEdge(px: Uint8ClampedArray, w: number, h: number): boolean {
  const edge: number[] = [];
  for (let x = 0; x < w; x++) edge.push(x, (h - 1) * w + x);
  for (let y = 1; y < h - 1; y++) edge.push(y * w, y * w + w - 1);
  const mid = [0, 1, 2].map(c => edge.map(i => px[i * 4 + c]).sort((a, b) => a - b)[edge.length >> 1]);
  return edge.filter(i => Math.hypot(px[i * 4] - mid[0], px[i * 4 + 1] - mid[1], px[i * 4 + 2] - mid[2]) < 14).length > edge.length * 0.95;
}

/** Mean of the square of side 2r+1 around every pixel. */
function blur(a: Float32Array, w: number, h: number, r: number): Float32Array {
  const sum = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += a[y * w + x];
      sum[(y + 1) * (w + 1) + x + 1] = sum[y * (w + 1) + x + 1] + row;
    }
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
      out[y * w + x] = (sum[y1 * (w + 1) + x1] - sum[y0 * (w + 1) + x1] - sum[y1 * (w + 1) + x0] + sum[y0 * (w + 1) + x0]) / ((x1 - x0) * (y1 - y0));
    }
  }
  return out;
}

const gray = (px: Uint8ClampedArray, i: number) => (px[i * 4] * 0.299 + px[i * 4 + 1] * 0.587 + px[i * 4 + 2] * 0.114) / 255;

/** Writes the small mask onto the large picture, letting the edge follow the picture itself (guided filter). */
function apply(full: ImageData, small: Uint8ClampedArray, mask: Uint8Array, w: number, h: number) {
  const n = w * h;
  const I = new Float32Array(n), p = Float32Array.from(mask);
  for (let i = 0; i < n; i++) I[i] = gray(small, i);
  const r = 2;
  const mI = blur(I, w, h, r), mp = blur(p, w, h, r);
  const mIp = blur(I.map((v, i) => v * p[i]), w, h, r), mII = blur(I.map(v => v * v), w, h, r);
  const a = new Float32Array(n), b = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    a[i] = (mIp[i] - mI[i] * mp[i]) / (mII[i] - mI[i] * mI[i] + 0.002);
    b[i] = mp[i] - a[i] * mI[i];
  }
  const A = blur(a, w, h, r), B = blur(b, w, h, r);
  const { width: W, height: H, data } = full;
  for (let y = 0; y < H; y++) {
    const sy = Math.min(h - 1, Math.max(0, ((y + 0.5) * h) / H - 0.5)), y0 = Math.floor(sy), y1 = Math.min(h - 1, y0 + 1), fy = sy - y0;
    for (let x = 0; x < W; x++) {
      const sx = Math.min(w - 1, Math.max(0, ((x + 0.5) * w) / W - 0.5)), x0 = Math.floor(sx), x1 = Math.min(w - 1, x0 + 1), fx = sx - x0;
      const at = (m: Float32Array) => (m[y0 * w + x0] * (1 - fx) + m[y0 * w + x1] * fx) * (1 - fy) + (m[y1 * w + x0] * (1 - fx) + m[y1 * w + x1] * fx) * fy;
      const i = y * W + x;
      const q = at(A) * gray(data, i) + at(B);
      data[i * 4 + 3] = Math.round(data[i * 4 + 3] * Math.min(1, Math.max(0, (q - 0.3) / 0.4)));
    }
  }
}

const canvasOf = (w: number, h: number) => Object.assign(document.createElement("canvas"), { width: w, height: h });

/** A small copy of the picture, big enough to find the object in and small enough to be quick. */
export function smallCopy(original: HTMLCanvasElement, side = 180) {
  const k = Math.min(1, side / Math.max(original.width, original.height));
  const c = canvasOf(Math.max(8, Math.round(original.width * k)), Math.max(8, Math.round(original.height * k)));
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(original, 0, 0, c.width, c.height);
  return { ctx, w: c.width, h: c.height, px: ctx.getImageData(0, 0, c.width, c.height).data };
}

/**
 * Cuts the object of `original` into `target` (same size). `outline` is a rough line around it, in pixels.
 * Returns false, leaving `target` alone, when nothing stands out.
 */
export function findObject(original: HTMLCanvasElement, target: HTMLCanvasElement, strength: number, outline?: Point[]): boolean {
  const { ctx, w, h, px } = smallCopy(original);
  let inside: Uint8Array | null = null;
  if (outline) {
    const kx = w / original.width, ky = h / original.height;
    ctx.clearRect(0, 0, w, h);
    ctx.beginPath();
    outline.forEach((p, i) => (i ? ctx.lineTo(p.x * kx, p.y * ky) : ctx.moveTo(p.x * kx, p.y * ky)));
    ctx.closePath();
    ctx.fillStyle = "#000";
    ctx.fill();
    const drawn = ctx.getImageData(0, 0, w, h).data;
    inside = Uint8Array.from({ length: w * h }, (_, i) => (drawn[i * 4 + 3] > 127 ? 1 : 0));
  }
  const mask = cutOut(px, w, h, inside, (strength - 48) / 30);
  const found = mask.reduce((a, b) => a + b, 0);
  if (found < w * h * 0.005 || found > w * h * 0.985) return false;
  const out = target.getContext("2d")!;
  const full = original.getContext("2d")!.getImageData(0, 0, original.width, original.height);
  apply(full, px, mask, w, h);
  out.putImageData(full, 0, 0);
  return true;
}
