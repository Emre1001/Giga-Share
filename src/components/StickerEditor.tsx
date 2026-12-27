import { useEffect, useRef, useState, type PointerEvent, type ReactNode, type WheelEvent } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowUpToLine, CircleDashed, Eraser, ImagePlus, Lasso, Minus, Pencil, Plus, RotateCcw, RotateCw, Scissors, Smile, Sparkles, Trash2, Type, Undo2, Wand2, Brush, LassoSelect,
} from "lucide-react";
import { brush, keepInside, removeAt, removeBackground } from "../lib/cutout";
import { useT } from "../lib/i18n";
import { findObject, flatEdge, smallCopy } from "../lib/segment";
import { toBase64 } from "../lib/media";
import { spring } from "../lib/motion";
import { EmojiGrid } from "./EmojiPanel";
import { DialogHead, Modal } from "./Modal";

const SIZE = 512;
const MAX_BYTES = 760 * 1024;
const COLORS = ["#ffffff", "#111114", "#e5342f", "#ff8a00", "#ffd000", "#1fae66", "#0a5cff", "#8b3dff", "#ff4fa3"];

type Mode = "move" | "draw" | "cut" | "emoji" | "text";
type CutTool = "smart" | "wand" | "lasso" | "erase" | "restore";
interface Point { x: number; y: number }
interface Layer {
  id: number;
  bitmap: HTMLCanvasElement;
  /** Pictures only: untouched, for bringing erased parts back. */
  original?: HTMLCanvasElement;
  x: number;
  y: number;
  scale: number;
  turn: number;
}

const canvasOf = (w: number, h: number) => Object.assign(document.createElement("canvas"), { width: Math.max(1, Math.round(w)), height: Math.max(1, Math.round(h)) });
const copyOf = (c: HTMLCanvasElement) => {
  const n = canvasOf(c.width, c.height);
  n.getContext("2d")!.drawImage(c, 0, 0);
  return n;
};

/** Canvas point → pixel of a layer. */
function toLayer(l: Layer, p: Point): Point {
  const dx = p.x - l.x, dy = p.y - l.y, c = Math.cos(-l.turn), s = Math.sin(-l.turn);
  return { x: (dx * c - dy * s) / l.scale + l.bitmap.width / 2, y: (dx * s + dy * c) / l.scale + l.bitmap.height / 2 };
}

function hit(l: Layer, p: Point) {
  const q = toLayer(l, p);
  if (q.x < 0 || q.y < 0 || q.x >= l.bitmap.width || q.y >= l.bitmap.height) return false;
  // Emoji and text can be grabbed anywhere in their box, pictures only where they show.
  return !l.original || l.bitmap.getContext("2d")!.getImageData(q.x, q.y, 1, 1).data[3] > 16;
}

function drawLayers(ctx: CanvasRenderingContext2D, layers: Layer[], paint: HTMLCanvasElement) {
  for (const l of layers) {
    ctx.save();
    ctx.translate(l.x, l.y);
    ctx.rotate(l.turn);
    ctx.scale(l.scale, l.scale);
    ctx.drawImage(l.bitmap, -l.bitmap.width / 2, -l.bitmap.height / 2);
    ctx.restore();
  }
  ctx.drawImage(paint, 0, 0);
}

/** The finished sticker, with the white rim if wanted. */
function compose(layers: Layer[], paint: HTMLCanvasElement, rim: boolean): HTMLCanvasElement {
  const art = canvasOf(SIZE, SIZE);
  drawLayers(art.getContext("2d")!, layers, paint);
  if (!rim) return art;
  const white = copyOf(art);
  const w = white.getContext("2d")!;
  w.globalCompositeOperation = "source-in";
  w.fillStyle = "#fff";
  w.fillRect(0, 0, SIZE, SIZE);
  const out = canvasOf(SIZE, SIZE);
  const o = out.getContext("2d")!;
  for (let a = 0; a < 24; a++) o.drawImage(white, Math.cos((a / 24) * Math.PI * 2) * 9, Math.sin((a / 24) * Math.PI * 2) * 9);
  o.drawImage(art, 0, 0);
  return out;
}

function emojiBitmap(e: string) {
  const c = canvasOf(240, 240);
  const ctx = c.getContext("2d")!;
  ctx.font = '196px "Segoe UI Emoji","Noto Color Emoji","Apple Color Emoji",sans-serif';
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(e, 120, 132);
  return c;
}

function textBitmap(text: string, color: string) {
  const font = '800 92px Geist,"Segoe UI",Roboto,sans-serif';
  const probe = canvasOf(1, 1).getContext("2d")!;
  probe.font = font;
  const c = canvasOf(probe.measureText(text).width + 40, 130);
  const ctx = c.getContext("2d")!;
  ctx.font = font;
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  ctx.lineWidth = 12;
  ctx.strokeStyle = color === "#111114" ? "#fff" : "#111114";
  ctx.strokeText(text, 20, 68);
  ctx.fillStyle = color;
  ctx.fillText(text, 20, 68);
  return c;
}

function Tool({ on, label, onClick, children, disabled }: { on?: boolean; label: string; onClick: () => void; children: ReactNode; disabled?: boolean }) {
  return <button type="button" className={`tool ${on ? "on" : ""}`} aria-pressed={on} disabled={disabled} onClick={onClick}>{children}<span>{label}</span></button>;
}

function Swatches({ label, color, onColor }: { label: string; color: string; onColor: (c: string) => void }) {
  return (
    <div className="swatches" role="radiogroup" aria-label={label}>
      {COLORS.map(c => <button type="button" key={c} role="radio" aria-checked={color === c} aria-label={c} style={{ background: c }} onClick={() => onColor(c)} />)}
    </div>
  );
}

export function StickerEditor({ open, onClose, onSave }: { open: boolean; onClose: () => void; onSave: (data: string) => void }) {
  const { t } = useT();
  return (
    <Modal open={open} onClose={onClose} label={t("createSticker")}>
      <Editor onClose={onClose} onSave={onSave} />
    </Modal>
  );
}

/** Lives only while the dialog is open, so every sticker starts on an empty sheet. */
function Editor({ onClose, onSave }: { onClose: () => void; onSave: (data: string) => void }) {
  const { t } = useT();
  const view = useRef<HTMLCanvasElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const layers = useRef<Layer[]>([]);
  const paint = useRef(canvasOf(SIZE, SIZE));
  const undo = useRef<(() => void)[]>([]);
  const lasso = useRef<Point[]>([]);
  const pointers = useRef(new Map<number, Point>());
  const last = useRef<Point | null>(null);
  const nextId = useRef(1);
  const [version, setVersion] = useState(0);
  const [mode, setMode] = useState<Mode>("move");
  const [tool, setTool] = useState<CutTool>("smart");
  const [selected, setSelected] = useState<number | null>(null);
  const [color, setColor] = useState(COLORS[6]);
  const [pen, setPen] = useState(14);
  const [rubber, setRubber] = useState(false);
  const [tolerance, setTolerance] = useState(48);
  const [rim, setRim] = useState(true);
  const [words, setWords] = useState("");
  const [busy, setBusy] = useState(false);
  const [cutting, setCutting] = useState(false);
  const [missed, setMissed] = useState(false);
  const redraw = () => setVersion(v => v + 1);

  const current = () => layers.current.find(l => l.id === selected);
  // Background tools work on the chosen picture, else on the topmost one.
  const picture = () => (current()?.original ? current() : [...layers.current].reverse().find(l => l.original));

  const remember = (restore: () => void) => {
    undo.current.push(restore);
    if (undo.current.length > 30) undo.current.shift();
  };
  const rememberLayers = () => {
    const before = layers.current.map(l => ({ ...l }));
    remember(() => { layers.current = before; });
  };
  const rememberPixels = (c: HTMLCanvasElement) => {
    const before = c.getContext("2d")!.getImageData(0, 0, c.width, c.height);
    remember(() => c.getContext("2d")!.putImageData(before, 0, 0));
  };
  const back = () => { undo.current.pop()?.(); redraw(); };

  useEffect(() => {
    const ctx = view.current?.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, SIZE, SIZE);
    ctx.drawImage(compose(layers.current, paint.current, rim), 0, 0);
    const l = mode === "move" ? current() : undefined;
    if (l) {
      ctx.save();
      ctx.translate(l.x, l.y);
      ctx.rotate(l.turn);
      const w = l.bitmap.width * l.scale, h = l.bitmap.height * l.scale;
      ctx.setLineDash([10, 8]);
      ctx.lineWidth = 3;
      ctx.strokeStyle = "#0a5cff";
      ctx.strokeRect(-w / 2, -h / 2, w, h);
      ctx.restore();
    }
    if (lasso.current.length > 1) {
      ctx.save();
      ctx.lineWidth = 4;
      ctx.setLineDash([12, 8]);
      ctx.strokeStyle = "#0a5cff";
      ctx.beginPath();
      lasso.current.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.stroke();
      ctx.restore();
    }
  }, [version, selected, mode, rim]);

  const add = (bitmap: HTMLCanvasElement, scale: number, original?: HTMLCanvasElement) => {
    rememberLayers();
    const id = nextId.current++;
    const step = (layers.current.length % 4) * 22;
    layers.current = [...layers.current, { id, bitmap, original, x: SIZE / 2 + step, y: SIZE / 2 + step, scale, turn: 0 }];
    setSelected(id);
    setMode("move");
    redraw();
  };

  const addPicture = (f?: File) => {
    if (!f) return;
    const url = URL.createObjectURL(f);
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, 900 / Math.max(img.width, img.height));
      const c = canvasOf(img.width * k, img.height * k);
      c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      add(c, Math.min(1, (SIZE - 44) / Math.max(c.width, c.height)), copyOf(c));
    };
    img.src = url;
  };

  const at = (e: { clientX: number; clientY: number }): Point => {
    const box = view.current!.getBoundingClientRect();
    return { x: ((e.clientX - box.left) * SIZE) / box.width, y: ((e.clientY - box.top) * SIZE) / box.height };
  };

  const stroke = (from: Point, to: Point) => {
    const ctx = paint.current.getContext("2d")!;
    ctx.save();
    ctx.globalCompositeOperation = rubber ? "destination-out" : "source-over";
    ctx.strokeStyle = color;
    ctx.lineWidth = rubber ? pen * 2 : pen;
    ctx.lineCap = ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x + 0.01, to.y);
    ctx.stroke();
    ctx.restore();
  };

  const down = (e: PointerEvent) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = at(e);
    pointers.current.set(e.pointerId, p);
    if (pointers.current.size > 1) return;
    last.current = p;
    if (mode === "draw") {
      rememberPixels(paint.current);
      stroke(p, p);
    } else if (mode === "cut") {
      const l = picture();
      if (!l) return;
      setSelected(l.id);
      if (cutting) return;
      if (tool === "lasso" || tool === "smart") { lasso.current = [p]; }
      else {
        rememberPixels(l.bitmap);
        const q = toLayer(l, p);
        if (tool === "wand") removeAt(l.bitmap, q.x, q.y, tolerance);
        else brush(l.bitmap, l.original!, q, q, pen / l.scale, tool === "restore");
      }
    } else {
      const found = [...layers.current].reverse().find(l => hit(l, p));
      setSelected(found?.id ?? null);
      if (found) rememberLayers();
      setMode("move");
    }
    redraw();
  };

  const move = (e: PointerEvent) => {
    const before = pointers.current.get(e.pointerId);
    if (!before) return;
    const p = at(e);
    const others = [...pointers.current].filter(([id]) => id !== e.pointerId);
    pointers.current.set(e.pointerId, p);
    const l = current();
    if (mode === "move" && l && others.length) {
      // Two fingers: size and turn.
      const o = others[0][1];
      const was = Math.hypot(before.x - o.x, before.y - o.y), is = Math.hypot(p.x - o.x, p.y - o.y);
      if (was > 10) l.scale = Math.min(6, Math.max(0.05, (l.scale * is) / was));
      l.turn += Math.atan2(p.y - o.y, p.x - o.x) - Math.atan2(before.y - o.y, before.x - o.x);
    } else if (mode === "draw" && last.current) {
      stroke(last.current, p);
    } else if (mode === "cut") {
      const pic = picture();
      if (pic && (tool === "lasso" || tool === "smart") && lasso.current.length) lasso.current.push(p);
      else if (pic && (tool === "erase" || tool === "restore") && last.current) brush(pic.bitmap, pic.original!, toLayer(pic, last.current), toLayer(pic, p), pen / pic.scale, tool === "restore");
    } else if (mode === "move" && l) {
      l.x += p.x - before.x;
      l.y += p.y - before.y;
    }
    last.current = p;
    redraw();
  };

  const up = (e: PointerEvent) => {
    pointers.current.delete(e.pointerId);
    const l = picture();
    if (mode === "cut" && l && lasso.current.length > 2) {
      const outline = lasso.current.map(p => toLayer(l, p));
      if (tool === "lasso") {
        rememberPixels(l.bitmap);
        keepInside(l.bitmap, outline);
      } else if (tool === "smart") find(l, outline);
    }
    lasso.current = [];
    last.current = null;
    redraw();
  };

  const change = (edit: (l: Layer) => void) => {
    const l = current();
    if (!l) return;
    rememberLayers();
    const next = { ...l };
    edit(next);
    layers.current = layers.current.map(x => (x.id === l.id ? next : x));
    redraw();
  };
  const wheel = (e: WheelEvent) => {
    if (mode !== "move" || !current()) return;
    const l = current()!;
    l.scale = Math.min(6, Math.max(0.05, l.scale * (e.deltaY < 0 ? 1.07 : 0.93)));
    redraw();
  };

  /** Cuts the object out of the untouched picture; drawn around, only what is inside the line counts. */
  const find = (l: Layer, outline?: Point[]) => {
    setCutting(true);
    setMissed(false);
    // One frame first, so that the waiting shows.
    setTimeout(() => {
      rememberPixels(l.bitmap);
      const original = l.original!;
      const small = smallCopy(original);
      if (!outline && flatEdge(small.px, small.w, small.h)) {
        // Logos and drawings on one colour: taking that colour away is exact.
        const ctx = l.bitmap.getContext("2d")!;
        ctx.clearRect(0, 0, l.bitmap.width, l.bitmap.height);
        ctx.drawImage(original, 0, 0);
        removeBackground(l.bitmap, tolerance);
      } else if (!findObject(original, l.bitmap, tolerance, outline)) {
        undo.current.pop();
        setMissed(true);
      }
      setCutting(false);
      redraw();
    }, 40);
  };
  const auto = () => {
    const l = picture();
    if (l) find(l);
  };

  const save = async () => {
    setBusy(true);
    let sheet = compose(layers.current, paint.current, rim);
    let blob: Blob | null = null;
    for (const [type, quality, size] of [["image/webp", 0.9, SIZE], ["image/webp", 0.75, SIZE], ["image/png", 1, SIZE], ["image/png", 1, 384], ["image/png", 1, 256]] as const) {
      if (size !== sheet.width) {
        const small = canvasOf(size, size);
        small.getContext("2d")!.drawImage(sheet, 0, 0, size, size);
        sheet = small;
      }
      blob = await new Promise<Blob | null>(done => sheet.toBlob(done, type, quality));
      if (blob && blob.type === type && blob.size <= MAX_BYTES) break;
    }
    if (blob && blob.size <= MAX_BYTES) onSave(await toBase64(blob));
    setBusy(false);
  };

  const empty = !layers.current.length && !undo.current.length;
  const swatches = <Swatches label={t("color")} color={color} onColor={c => { setColor(c); setRubber(false); }} />;
  const hasPicture = layers.current.some(l => l.original);

  return (
    <>
      <DialogHead title={t("createSticker")} onClose={onClose} />
      <input ref={file} type="file" accept="image/*" hidden onChange={e => { addPicture(e.target.files?.[0]); e.target.value = ""; }} />
      <div className="sticker-stage">
        <canvas ref={view} width={SIZE} height={SIZE} className={mode} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onWheel={wheel} aria-label={t("createSticker")} />
        <AnimatePresence>
          {cutting && <motion.span className="sticker-busy" role="status" aria-label={t("cutOut")} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}><i /></motion.span>}
        </AnimatePresence>
        {empty && (
          <motion.button type="button" className="sticker-start" onClick={() => file.current?.click()} initial={{ opacity: 0, scale: 0.9 }} animate={{ opacity: 1, scale: 1 }} transition={spring}>
            <ImagePlus /><b>{t("choosePicture")}</b><small>{t("orDrawHint")}</small>
          </motion.button>
        )}
      </div>

      <div className="tools">
        <Tool label={t("picture")} onClick={() => file.current?.click()}><ImagePlus /></Tool>
        <Tool on={mode === "cut"} disabled={!hasPicture} label={t("cutOut")} onClick={() => setMode(m => (m === "cut" ? "move" : "cut"))}><Scissors /></Tool>
        <Tool on={mode === "draw"} label={t("draw")} onClick={() => setMode(m => (m === "draw" ? "move" : "draw"))}><Pencil /></Tool>
        <Tool on={mode === "emoji"} label={t("emoji")} onClick={() => setMode(m => (m === "emoji" ? "move" : "emoji"))}><Smile /></Tool>
        <Tool on={mode === "text"} label={t("text")} onClick={() => setMode(m => (m === "text" ? "move" : "text"))}><Type /></Tool>
        <Tool on={rim} label={t("rim")} onClick={() => setRim(r => !r)}><CircleDashed /></Tool>
        <Tool label={t("undo")} disabled={!undo.current.length} onClick={back}><Undo2 /></Tool>
      </div>

      <AnimatePresence mode="popLayout" initial={false}>
        <motion.div key={mode} className="tool-options" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={spring}>
          {mode === "cut" && (
            <>
              <div className="tools small">
                <Tool label={t("automatic")} disabled={cutting} onClick={auto}><Sparkles /></Tool>
                <Tool on={tool === "smart"} label={t("smartLasso")} onClick={() => setTool("smart")}><LassoSelect /></Tool>
                <Tool on={tool === "wand"} label={t("wand")} onClick={() => setTool("wand")}><Wand2 /></Tool>
                <Tool on={tool === "lasso"} label={t("lasso")} onClick={() => setTool("lasso")}><Lasso /></Tool>
                <Tool on={tool === "erase"} label={t("eraser")} onClick={() => setTool("erase")}><Eraser /></Tool>
                <Tool on={tool === "restore"} label={t("restore")} onClick={() => setTool("restore")}><Brush /></Tool>
              </div>
              {tool === "erase" || tool === "restore" ? (
                <label className="slider"><span>{t("brushSize")}</span><input type="range" min={6} max={60} value={pen} onChange={e => setPen(Number(e.target.value))} /></label>
              ) : tool !== "lasso" && (
                <label className="slider"><span>{t("strength")}</span><input type="range" min={8} max={130} value={tolerance} onChange={e => setTolerance(Number(e.target.value))} /></label>
              )}
              <p className="hint">{t(missed ? "cutNothing" : tool === "smart" ? "smartLassoHint" : tool === "lasso" ? "lassoHint" : tool === "wand" ? "wandHint" : "brushHint")}</p>
            </>
          )}
          {mode === "draw" && (
            <>
              {swatches}
              <div className="slider">
                <button type="button" className={`icon-btn ${rubber ? "accent" : ""}`} aria-pressed={rubber} aria-label={t("eraser")} title={t("eraser")} onClick={() => setRubber(r => !r)}><Eraser /></button>
                <input type="range" min={4} max={48} value={pen} aria-label={t("brushSize")} onChange={e => setPen(Number(e.target.value))} />
              </div>
            </>
          )}
          {mode === "emoji" && <div className="sticker-emoji"><EmojiGrid onPick={e => add(emojiBitmap(e), 0.8)} /></div>}
          {mode === "text" && (
            <form onSubmit={e => { e.preventDefault(); const v = words.trim(); if (!v) return; const bitmap = textBitmap(v, color); add(bitmap, Math.min(1, (SIZE - 40) / bitmap.width)); setWords(""); }}>
              <div className="text-row">
                <input className="input" autoFocus maxLength={30} value={words} placeholder={t("text")} aria-label={t("text")} onChange={e => setWords(e.target.value)} />
                <button className="btn btn-primary" disabled={!words.trim()}><Plus />{t("add")}</button>
              </div>
              {swatches}
            </form>
          )}
          {mode === "move" && (current() ? (
            <div className="layer-bar">
              <button type="button" className="icon-btn" aria-label={t("smaller")} title={t("smaller")} onClick={() => change(l => (l.scale *= 0.87))}><Minus /></button>
              <button type="button" className="icon-btn" aria-label={t("bigger")} title={t("bigger")} onClick={() => change(l => (l.scale *= 1.15))}><Plus /></button>
              <button type="button" className="icon-btn" aria-label={t("turnLeft")} title={t("turnLeft")} onClick={() => change(l => (l.turn -= Math.PI / 12))}><RotateCcw /></button>
              <button type="button" className="icon-btn" aria-label={t("turnRight")} title={t("turnRight")} onClick={() => change(l => (l.turn += Math.PI / 12))}><RotateCw /></button>
              <button type="button" className="icon-btn" aria-label={t("toFront")} title={t("toFront")} onClick={() => { const l = current()!; rememberLayers(); layers.current = [...layers.current.filter(x => x !== l), l]; redraw(); }}><ArrowUpToLine /></button>
              <button type="button" className="icon-btn danger" aria-label={t("remove")} title={t("remove")} onClick={() => { rememberLayers(); layers.current = layers.current.filter(l => l.id !== selected); setSelected(null); redraw(); }}><Trash2 /></button>
            </div>
          ) : <p className="hint">{t("moveHint")}</p>)}
        </motion.div>
      </AnimatePresence>

      <div className="btn-row end">
        <button type="button" className="btn btn-line" onClick={onClose}>{t("cancel")}</button>
        <button type="button" className="btn btn-primary" disabled={empty || busy} onClick={save}>{t("saveSticker")}</button>
      </div>
    </>
  );
}
