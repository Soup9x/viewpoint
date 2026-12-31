import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { clock } from '../ui.tsx';

export interface Point { at: number; value: number }

const HEIGHT = 150;
const PAD = { top: 12, right: 12, bottom: 24, left: 52 };

/** One measure over time. Point at it, or use the arrow keys, to read a moment. */
export function Chart({ title, note, points, max, format }: { title: string; note: string; points: Point[]; max: number; format: (n: number) => string }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [at, setAt] = useState<number | null>(null);
  useEffect(() => {
    const watch = new ResizeObserver(([e]) => setWidth(e!.contentRect.width));
    watch.observe(box.current!);
    return () => watch.disconnect();
  }, []);

  const first = points[0];
  const last = points.at(-1);
  if (!first || !last) return null;
  const inner = { w: Math.max(0, width - PAD.left - PAD.right), h: HEIGHT - PAD.top - PAD.bottom };
  const x = (p: Point) => PAD.left + (last.at === first.at ? inner.w : ((p.at - first.at) / (last.at - first.at)) * inner.w);
  const y = (value: number) => PAD.top + inner.h * (1 - Math.min(value, max) / max);
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(p).toFixed(1)} ${y(p.value).toFixed(1)}`).join('');
  // A shorter history can replace a longer one while someone is pointing at it.
  const index = at === null ? null : Math.min(at, points.length - 1);
  const seen = index === null ? null : points[index]!;
  const shown = seen ?? last;

  const point = (e: PointerEvent) => {
    const px = e.clientX - box.current!.getBoundingClientRect().left;
    let best = 0;
    points.forEach((p, i) => { if (Math.abs(x(p) - px) < Math.abs(x(points[best]!) - px)) best = i; });
    setAt(best);
  };
  const key = (e: KeyboardEvent) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!step) return;
    e.preventDefault();
    setAt(Math.max(0, Math.min(points.length - 1, (index ?? points.length - 1) + step)));
  };

  return (
    <section className="panel chart">
      <header>
        <h3>{title}</h3>
        <p className="chart-value"><b>{format(shown.value)}</b> <span className="muted">{seen ? `at ${clock(seen.at)}` : 'now'}</span></p>
      </header>
      <p className="muted chart-note">{note}</p>
      <div
        ref={box}
        className="plot"
        tabIndex={0}
        role="img"
        aria-label={`${title}, ${format(shown.value)} ${seen ? `at ${clock(seen.at)}` : 'now'}. Use the left and right arrow keys to read other moments.`}
        onPointerMove={point}
        onPointerLeave={() => setAt(null)}
        onKeyDown={key}
        onBlur={() => setAt(null)}
      >
        {width > 0 && (
          <svg width={width} height={HEIGHT} aria-hidden="true">
            {[0, max / 2, max].map((v) => (
              <g key={v}>
                <line className="grid" x1={PAD.left} x2={width - PAD.right} y1={y(v)} y2={y(v)} />
                <text x={PAD.left - 8} y={y(v) + 4} textAnchor="end">{format(v)}</text>
              </g>
            ))}
            {last.at > first.at && <text x={PAD.left} y={HEIGHT - 6}>{clock(first.at)}</text>}
            <text x={width - PAD.right} y={HEIGHT - 6} textAnchor="end">{clock(last.at)}</text>
            {points.length > 1 && <path className="wash" d={`${line}L${x(last)} ${y(0)}L${x(first)} ${y(0)}Z`} />}
            {points.length > 1 && <path className="line" d={line} />}
            {seen && <line className="cross" x1={x(seen)} x2={x(seen)} y1={PAD.top} y2={y(0)} />}
            <circle className="dot" cx={x(shown)} cy={y(shown.value)} r="5" />
          </svg>
        )}
      </div>
    </section>
  );
}
