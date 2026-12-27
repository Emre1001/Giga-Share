import { useEffect, useRef, useState, type PointerEvent } from "react";
import { ImagePlus, Trash2, ZoomIn } from "lucide-react";
import { useT } from "../lib/i18n";
import { toBase64 } from "../lib/media";
import { DialogHead, Modal } from "./Modal";

const STAGE = 232;
const OUT = 256;

interface Props {
  open: boolean;
  title: string;
  sub?: string;
  /** There is a picture that can be removed. */
  removable: boolean;
  onClose: () => void;
  /** Base64 of the new picture, or null to remove it. */
  onSave: (data: string | null) => void;
}

/** Choose a picture, then move and zoom it inside the circle. */
export function PicturePicker({ open, title, sub, removable, onClose, onSave }: Props) {
  const { t } = useT();
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [zoom, setZoom] = useState(1);
  const [pos, setPos] = useState({ x: 0, y: 0 });
  const file = useRef<HTMLInputElement>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => { if (open) setImg(null); }, [open]);

  const scale = img ? Math.max(STAGE / img.width, STAGE / img.height) * zoom : 1;
  const clamp = (p: { x: number; y: number }, s: number) => img
    ? { x: Math.min(0, Math.max(STAGE - img.width * s, p.x)), y: Math.min(0, Math.max(STAGE - img.height * s, p.y)) }
    : p;

  const choose = (f?: File) => {
    if (!f) return;
    const url = URL.createObjectURL(f);
    const image = new Image();
    image.onload = () => {
      const s = Math.max(STAGE / image.width, STAGE / image.height);
      setImg(image);
      setZoom(1);
      setPos({ x: (STAGE - image.width * s) / 2, y: (STAGE - image.height * s) / 2 });
    };
    image.src = url;
  };

  // Zooming keeps the middle of the circle where it is.
  const zoomTo = (z: number) => {
    if (!img) return;
    const next = Math.max(STAGE / img.width, STAGE / img.height) * z;
    const k = next / scale;
    setZoom(z);
    setPos(clamp({ x: STAGE / 2 - (STAGE / 2 - pos.x) * k, y: STAGE / 2 - (STAGE / 2 - pos.y) * k }, next));
  };

  const down = (e: PointerEvent) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX - pos.x, y: e.clientY - pos.y };
  };
  const move = (e: PointerEvent) => {
    if (drag.current) setPos(clamp({ x: e.clientX - drag.current.x, y: e.clientY - drag.current.y }, scale));
  };

  const save = async () => {
    if (!img) return;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = OUT;
    const k = OUT / STAGE;
    canvas.getContext("2d")!.drawImage(img, pos.x * k, pos.y * k, img.width * scale * k, img.height * scale * k);
    const encode = (type: string) => new Promise<Blob | null>(done => canvas.toBlob(done, type, 0.86));
    let blob = await encode("image/webp");
    // Some engines cannot write webp and hand back a large PNG instead.
    if (blob?.type !== "image/webp") blob = await encode("image/jpeg");
    if (blob) onSave(await toBase64(blob));
  };

  return (
    <Modal open={open} onClose={onClose} label={title}>
      <DialogHead title={title} sub={sub} onClose={onClose} />
      <input ref={file} type="file" accept="image/*" hidden onChange={e => { choose(e.target.files?.[0]); e.target.value = ""; }} />
      {img ? (
        <>
          <div className="crop" style={{ width: STAGE, height: STAGE }} onPointerDown={down} onPointerMove={move} onPointerUp={() => (drag.current = null)} onPointerCancel={() => (drag.current = null)}>
            <img src={img.src} alt="" draggable={false} style={{ width: img.width * scale, height: img.height * scale, transform: `translate(${pos.x}px, ${pos.y}px)` }} />
          </div>
          <label className="slider"><ZoomIn aria-hidden /><input type="range" min={1} max={4} step={0.01} value={zoom} aria-label={t("zoom")} onChange={e => zoomTo(Number(e.target.value))} /></label>
          <div className="btn-row">
            <button className="btn btn-line" onClick={() => file.current?.click()}><ImagePlus />{t("otherPicture")}</button>
            <button className="btn btn-primary" onClick={save}>{t("save")}</button>
          </div>
        </>
      ) : (
        <div className="menu-list">
          <button className="btn btn-primary" onClick={() => file.current?.click()}><ImagePlus />{t("choosePicture")}</button>
          {removable && <button className="btn btn-danger" onClick={() => onSave(null)}><Trash2 />{t("removePicture")}</button>}
        </div>
      )}
    </Modal>
  );
}
