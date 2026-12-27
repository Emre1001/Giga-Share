// Removing a background by hand or by colour, on the pixels of one picture.

/** Makes everything see-through that is connected to the seeds and looks like them. */
function flood(img: ImageData, seeds: number[], tolerance: number) {
  const { width: w, height: h, data } = img;
  const gone = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  const from = new Int32Array(w * h);
  let head = 0, tail = 0;
  for (const s of seeds) {
    if (gone[s] || !data[s * 4 + 3]) continue;
    gone[s] = 1;
    from[tail] = s;
    queue[tail++] = s;
  }
  const dist = (a: number, b: number) => {
    const x = a * 4, y = b * 4;
    return Math.hypot(data[x] - data[y], data[x + 1] - data[y + 1], data[x + 2] - data[y + 2]);
  };
  while (head < tail) {
    const seed = from[head], p = queue[head++];
    const x = p % w;
    for (const n of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w]) {
      if (n < 0 || n >= w * h || gone[n] || !data[n * 4 + 3]) continue;
      // Like the seed, or a soft step away from the neighbour (gradients and shadows).
      const off = dist(n, seed);
      if (off > tolerance && !(dist(n, p) < tolerance * 0.22 && off < tolerance * 1.9)) continue;
      gone[n] = 1;
      from[tail] = seed;
      queue[tail++] = n;
    }
  }
  for (let i = 0; i < w * h; i++) {
    if (gone[i]) data[i * 4 + 3] = 0;
  }
  // Soften the new edge.
  for (let i = 0; i < w * h; i++) {
    if (gone[i] || !data[i * 4 + 3]) continue;
    const x = i % w;
    const open = (x > 0 && gone[i - 1]) || (x < w - 1 && gone[i + 1]) || (i >= w && gone[i - w]) || (i < w * (h - 1) && gone[i + w]);
    if (open) data[i * 4 + 3] = Math.round(data[i * 4 + 3] * 0.55);
  }
}

/** Removes the background: whatever reaches in from the edges of the picture. */
export function removeBackground(canvas: HTMLCanvasElement, tolerance: number) {
  const ctx = canvas.getContext("2d")!;
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const { width: w, height: h } = img;
  const seeds: number[] = [];
  for (let x = 0; x < w; x += 2) seeds.push(x, (h - 1) * w + x);
  for (let y = 0; y < h; y += 2) seeds.push(y * w, y * w + w - 1);
  flood(img, seeds, tolerance);
  ctx.putImageData(img, 0, 0);
}

/** The magic wand: removes the area of this colour around the tapped spot. */
export function removeAt(canvas: HTMLCanvasElement, x: number, y: number, tolerance: number) {
  if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) return;
  const ctx = canvas.getContext("2d")!;
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  flood(img, [Math.floor(y) * canvas.width + Math.floor(x)], tolerance);
  ctx.putImageData(img, 0, 0);
}

/** Lasso: keeps only what lies inside the drawn outline. */
export function keepInside(canvas: HTMLCanvasElement, points: { x: number; y: number }[]) {
  if (points.length < 3) return;
  const ctx = canvas.getContext("2d")!;
  ctx.save();
  ctx.globalCompositeOperation = "destination-in";
  ctx.beginPath();
  points.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

/** Eraser and its opposite: a round brush that takes away or brings back the original. */
export function brush(canvas: HTMLCanvasElement, original: HTMLCanvasElement, from: { x: number; y: number }, to: { x: number; y: number }, radius: number, restore: boolean) {
  const ctx = canvas.getContext("2d")!;
  const steps = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / (radius / 3)));
  for (let i = 0; i <= steps; i++) {
    const x = from.x + ((to.x - from.x) * i) / steps, y = from.y + ((to.y - from.y) * i) / steps;
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.clip();
    if (restore) ctx.drawImage(original, 0, 0);
    else ctx.clearRect(x - radius, y - radius, radius * 2, radius * 2);
    ctx.restore();
  }
}
