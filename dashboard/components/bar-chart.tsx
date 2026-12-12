'use client';

import { useEffect, useId, useRef, useState } from 'react';

export interface Series {
  key: string;
  label: string;
  /** A CSS color role, e.g. var(--series-1); status roles carry an icon in the legend and tooltip. */
  color: string;
  icon?: string;
}

export interface Row {
  /** ISO time of the bucket start. */
  at: string;
  values: Record<string, number>;
}

const H = 180;
const PAD = { top: 8, right: 8, bottom: 24, left: 36 };
const GAP = 2; // surface gap between stacked segments and between bars

/** Even maxima, so the middle gridline is a whole count too. */
function niceMax(v: number): number {
  if (v <= 4) return 4;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 4, 6, 8, 10]) if (m * p >= v && (m * p) % 2 === 0) return m * p;
  return 10 * p;
}

/** Renders at the container's real width, so text keeps its size at any layout width. */
function useWidth(): [React.RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(640);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => e && setW(Math.max(240, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

const hourLabel = (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** Stacked hourly bars: one y-axis, recessive grid, legend, hover tooltip, and a table view. */
export function StackedBars({ title, series, rows }: { title: string; series: Series[]; rows: Row[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const [asTable, setAsTable] = useState(false);
  const [box, W] = useWidth();
  const id = useId();
  const totals = rows.map((r) => series.reduce((s, x) => s + (r.values[x.key] ?? 0), 0));
  const max = niceMax(Math.max(0, ...totals));
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const band = plotW / Math.max(rows.length, 1);
  const barW = Math.max(2, band - GAP);
  const y = (v: number) => PAD.top + plotH - (v / max) * plotH;
  const ticks = [0, max / 2, max];
  const labelEvery = Math.ceil(rows.length / Math.max(2, Math.floor(plotW / 70)));
  const hovered = hover !== null ? rows[hover] : undefined;

  return (
    <figure
      className="min-w-0 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800"
      aria-labelledby={`${id}-t`}
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <figcaption id={`${id}-t`} className="text-sm font-medium">
          {title}
        </figcaption>
        <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--text-secondary)]">
          {series.map((s) => (
            <span key={s.key} className="inline-flex items-center gap-1">
              <span
                className="inline-block h-2.5 w-2.5 rounded-sm"
                style={{ background: s.color }}
                aria-hidden
              />
              {s.icon && <span aria-hidden>{s.icon}</span>}
              {s.label}
            </span>
          ))}
          <button type="button" className="underline" onClick={() => setAsTable((v) => !v)}>
            {asTable ? 'Show chart' : 'Show table'}
          </button>
        </div>
      </div>
      {asTable ? (
        <div className="max-h-64 overflow-auto">
          <table className="num w-full text-xs">
            <thead>
              <tr className="text-left text-[var(--text-secondary)]">
                <th className="py-1 pr-3 font-medium">Hour</th>
                {series.map((s) => (
                  <th key={s.key} className="py-1 pr-3 text-right font-medium">
                    {s.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.at}>
                  <td className="py-0.5 pr-3">{hourLabel(r.at)}</td>
                  {series.map((s) => (
                    <td key={s.key} className="py-0.5 pr-3 text-right">
                      {r.values[s.key] ?? 0}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="relative w-full overflow-hidden" ref={box}>
          <svg
            width={W}
            height={H}
            viewBox={`0 0 ${W} ${H}`}
            className="block"
            role="img"
            aria-label={`${title}, last ${rows.length} hours`}
          >
            {ticks.map((t) => (
              <g key={t}>
                <line
                  x1={PAD.left}
                  x2={W - PAD.right}
                  y1={y(t)}
                  y2={y(t)}
                  stroke="var(--grid)"
                  strokeWidth={1}
                />
                <text
                  x={PAD.left - 6}
                  y={y(t) + 3}
                  textAnchor="end"
                  fontSize={11}
                  fill="var(--text-secondary)"
                  className="num"
                >
                  {t}
                </text>
              </g>
            ))}
            {rows.map((r, i) => {
              const x = PAD.left + i * band + GAP / 2;
              let base = 0;
              const segs = series
                .map((s) => ({ s, v: r.values[s.key] ?? 0 }))
                .filter((seg) => seg.v > 0)
                .map((seg, j, all) => {
                  const y0 = y(base);
                  base += seg.v;
                  const y1 = y(base);
                  const top = j === all.length - 1;
                  const h = Math.max(0, y0 - y1 - (top ? 0 : GAP));
                  const r4 = Math.min(4, h / 2, barW / 2);
                  const d = top
                    ? `M${x},${y0} V${y1 + r4} Q${x},${y1} ${x + r4},${y1} H${x + barW - r4} Q${x + barW},${y1} ${x + barW},${y1 + r4} V${y0} Z`
                    : `M${x},${y0} V${y0 - h} H${x + barW} V${y0} Z`;
                  return (
                    <path
                      key={seg.s.key}
                      d={d}
                      fill={seg.s.color}
                      opacity={hover === null || hover === i ? 1 : 0.45}
                    />
                  );
                });
              return (
                <g key={r.at}>
                  {segs}
                  {i % labelEvery === 0 && (
                    <text
                      x={x + barW / 2}
                      y={H - 6}
                      textAnchor="middle"
                      fontSize={11}
                      fill="var(--text-secondary)"
                    >
                      {hourLabel(r.at)}
                    </text>
                  )}
                  {/* Hit target: the whole column, larger than the mark. */}
                  <rect
                    x={PAD.left + i * band}
                    y={PAD.top}
                    width={band}
                    height={plotH}
                    fill="transparent"
                    onMouseEnter={() => setHover(i)}
                    onMouseLeave={() => setHover(null)}
                    onFocus={() => setHover(i)}
                    onBlur={() => setHover(null)}
                    tabIndex={0}
                    aria-label={`${hourLabel(r.at)}: ${series.map((s) => `${s.label} ${r.values[s.key] ?? 0}`).join(', ')}`}
                  />
                </g>
              );
            })}
          </svg>
          {hovered && hover !== null && (
            <div
              role="tooltip"
              className="pointer-events-none absolute top-0 z-10 min-w-36 rounded-md border border-neutral-200 bg-[var(--surface)] px-2 py-1.5 text-xs shadow-sm dark:border-neutral-700"
              // Beside the hovered column, on the side with more room, so it never covers the bar.
              style={
                PAD.left + (hover + 0.5) * band > W / 2
                  ? { right: `${W - (PAD.left + hover * band) + 6}px` }
                  : { left: `${PAD.left + (hover + 1) * band + 6}px` }
              }
            >
              <div className="mb-1 font-medium">{hourLabel(hovered.at)}</div>
              {series.map((s) => (
                <div key={s.key} className="num flex items-center gap-1.5">
                  <span
                    className="inline-block h-2 w-2 rounded-sm"
                    style={{ background: s.color }}
                    aria-hidden
                  />
                  {s.icon && <span aria-hidden>{s.icon}</span>}
                  <span className="text-[var(--text-secondary)]">{s.label}</span>
                  <span className="ml-auto pl-3">{hovered.values[s.key] ?? 0}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </figure>
  );
}
