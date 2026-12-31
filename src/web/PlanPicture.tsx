import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { PLAN } from '../shared/types.ts';
import { Check, Dialog, Field, useAction } from './ui.tsx';

/** Parts of the picture to keep, as fractions of its width and height. */
interface Crop { left: number; top: number; right: number; bottom: number }
const WHOLE: Crop = { left: 0, top: 0, right: 1, bottom: 1 };
const CORNERS = [
  { name: 'top left', x: 'left', y: 'top' },
  { name: 'top right', x: 'right', y: 'top' },
  { name: 'bottom left', x: 'left', y: 'bottom' },
  { name: 'bottom right', x: 'right', y: 'bottom' },
] as const;
type Corner = (typeof CORNERS)[number];

/** Big enough to read small print on a large screen, small enough for a phone to handle. */
const LONGEST = 2000;
/** Base64 characters. The server refuses anything over 4 MB. */
const MAX_LENGTH = 2_500_000;
const PAPER = '#16181d';

const canvasOf = (w: number, h: number) => {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w));
  canvas.height = Math.max(1, Math.round(h));
  return { canvas, ctx: canvas.getContext('2d', { willReadFrequently: true })! };
};

/** Reads the file in the browser, so only the finished picture is ever sent. This also drops where a photo was taken. */
async function read(file: File): Promise<HTMLCanvasElement> {
  if (file.type === 'application/pdf') throw new Error('PDFs don’t work here yet. Open the PDF, take a screenshot of the floor plan, and choose that.');
  const image = await createImageBitmap(file).catch(() => {
    throw new Error('Viewpoint can’t open that file. Choose a photo, a screenshot, or a PNG or JPEG picture.');
  });
  const scale = Math.min(1, LONGEST / Math.max(image.width, image.height));
  const { canvas, ctx } = canvasOf(image.width * scale, image.height * scale);
  // Without this, see-through parts of a drawing turn black.
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  image.close();
  return canvas;
}

function turned(from: HTMLCanvasElement) {
  const { canvas, ctx } = canvasOf(from.height, from.width);
  ctx.translate(canvas.width, 0);
  ctx.rotate(Math.PI / 2);
  ctx.drawImage(from, 0, 0);
  return canvas;
}

/** Most floor plans are dark lines on white paper, which would glare behind the TVs. */
function isLight(picture: HTMLCanvasElement) {
  const { canvas, ctx } = canvasOf(40, 40);
  ctx.drawImage(picture, 0, 0, 40, 40);
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  let sum = 0;
  for (let i = 0; i < data.length; i += 4) sum += data[i]! + data[i + 1]! + data[i + 2]!;
  return sum / (data.length / 4) / 3 > 140;
}

/** Swaps light and dark but keeps each color's hue, so a red wall stays red. */
function flip(ctx: CanvasRenderingContext2D) {
  const image = ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height);
  const { data } = image;
  for (let i = 0; i < data.length; i += 4) {
    const [r, g, b] = [data[i]!, data[i + 1]!, data[i + 2]!];
    const shift = 255 - Math.max(r, g, b) - Math.min(r, g, b);
    data[i] = r + shift;
    data[i + 1] = g + shift;
    data[i + 2] = b + shift;
  }
  ctx.putImageData(image, 0, 0);
}

/** The finished picture: cropped, and centered on a sheet with the plan's own shape. */
function finish(picture: HTMLCanvasElement, crop: Crop, dark: boolean): string {
  const from = {
    x: crop.left * picture.width, y: crop.top * picture.height,
    w: (crop.right - crop.left) * picture.width, h: (crop.bottom - crop.top) * picture.height,
  };
  const part = canvasOf(from.w, from.h);
  part.ctx.drawImage(picture, from.x, from.y, from.w, from.h, 0, 0, part.canvas.width, part.canvas.height);
  if (dark) flip(part.ctx);
  for (const width of [LONGEST, 1400, 1000]) {
    const { canvas, ctx } = canvasOf(width, (width * PLAN.h) / PLAN.w);
    const scale = Math.min(canvas.width / part.canvas.width, canvas.height / part.canvas.height);
    const [w, h] = [part.canvas.width * scale, part.canvas.height * scale];
    ctx.fillStyle = PAPER;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(part.canvas, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
    const url = canvas.toDataURL('image/jpeg', 0.82);
    if (url.length < MAX_LENGTH) return url;
  }
  throw new Error('That picture has too much detail. Try a screenshot of it instead.');
}

/** Picks a picture of the floor plan and gets it ready. Nothing is saved until the layout is. */
export function PictureDialog({ onUse, onClose }: { onUse: (url: string, startOver: boolean) => void; onClose: () => void }) {
  const [picture, setPicture] = useState<HTMLCanvasElement | null>(null);
  const [crop, setCrop] = useState(WHOLE);
  const [dark, setDark] = useState(true);
  const [startOver, setStartOver] = useState(false);
  const { busy, note, run } = useAction();
  const choose = (file: File | undefined) => {
    if (!file) return;
    void run(async () => {
      const next = await read(file);
      setPicture(next);
      setCrop(WHOLE);
      setDark(isLight(next));
    });
  };
  return (
    <Dialog wide title="Add a picture of your floor plan" onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); if (picture) void run(async () => onUse(finish(picture, crop, dark), startOver)); }}>
        <Field label={picture ? 'Choose a different picture' : 'Choose a picture'} hint={picture ? undefined : 'A photo of a paper plan, a fire exit map or a screenshot all work. It stays on your own Viewpoint server.'}>
          <input type="file" accept="image/*,application/pdf" onChange={(e) => choose(e.target.files?.[0])} />
        </Field>
        {picture && (
          <>
            <p className="muted">Drag the corners so only the building is left.</p>
            <Cropper picture={picture} crop={crop} setCrop={setCrop} dark={dark} />
            <div className="row">
              <Check label="Dark, to match Viewpoint" checked={dark} onChange={setDark} />
              <button type="button" onClick={() => { setPicture(turned(picture)); setCrop(WHOLE); }}>Turn</button>
            </div>
            <Check label="Clear the rooms and drawings there now. Your TVs stay." checked={startOver} onChange={setStartOver} />
          </>
        )}
        {note}
        <footer>
          <button type="button" onClick={onClose}>Cancel</button>
          <button className="primary" disabled={busy || !picture}>Use this picture</button>
        </footer>
      </form>
    </Dialog>
  );
}

function Cropper({ picture, crop, setCrop, dark }: { picture: HTMLCanvasElement; crop: Crop; setCrop: (c: Crop) => void; dark: boolean }) {
  const view = useRef<HTMLCanvasElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const canvas = view.current!;
    const scale = Math.min(1, 1200 / Math.max(picture.width, picture.height));
    canvas.width = Math.round(picture.width * scale);
    canvas.height = Math.round(picture.height * scale);
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(picture, 0, 0, canvas.width, canvas.height);
    if (dark) flip(ctx);
  }, [picture, dark]);

  const move = (from: Crop, c: Corner, dx: number, dy: number) => {
    const low = (n: number, end: number) => Math.max(0, Math.min(end - 0.1, n));
    const high = (n: number, start: number) => Math.min(1, Math.max(start + 0.1, n));
    setCrop({
      ...from,
      [c.x]: c.x === 'left' ? low(from.left + dx, from.right) : high(from.right + dx, from.left),
      [c.y]: c.y === 'top' ? low(from.top + dy, from.bottom) : high(from.bottom + dy, from.top),
    });
  };
  const onPointerDown = (c: Corner) => (e: PointerEvent<HTMLElement>) => {
    const el = e.currentTarget;
    const rect = frame.current!.getBoundingClientRect();
    const { clientX, clientY } = e;
    el.setPointerCapture(e.pointerId);
    el.onpointermove = (m) => move(crop, c, (m.clientX - clientX) / rect.width, (m.clientY - clientY) / rect.height);
    el.onpointerup = el.onpointercancel = () => { el.onpointermove = null; };
  };
  const onKeyDown = (c: Corner) => (e: KeyboardEvent) => {
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!step) return;
    e.preventDefault();
    move(crop, c, step[0]! / 50, step[1]! / 50);
  };
  const part = (n: number) => `${n * 100}%`;
  return (
    <div className="cropper">
      <div ref={frame} style={{ width: `min(100%, calc(46dvh * ${picture.width / picture.height}))`, aspectRatio: `${picture.width} / ${picture.height}` }}>
        <div className="crop-view">
          <canvas ref={view} role="img" aria-label="Your picture" />
          <div className="crop" style={{ left: part(crop.left), top: part(crop.top), right: part(1 - crop.right), bottom: part(1 - crop.bottom) }} />
        </div>
        {CORNERS.map((c) => (
          <button
            key={c.name}
            type="button"
            className="resize"
            aria-label={`Crop, ${c.name} corner`}
            style={{ left: part(crop[c.x]), top: part(crop[c.y]), cursor: c.x === 'left' === (c.y === 'top') ? 'nwse-resize' : 'nesw-resize' }}
            onPointerDown={onPointerDown(c)}
            onKeyDown={onKeyDown(c)}
          />
        ))}
      </div>
    </div>
  );
}
