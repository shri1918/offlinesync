'use client';

import { useEffect, useState } from 'react';

function relative(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

/** Relative time, with the absolute time in the viewer's time zone on hover. */
export function Time({ iso }: { iso: string | null | undefined }) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  if (!iso) return <span className="text-neutral-400">—</span>;
  const at = new Date(iso);
  return (
    <time dateTime={iso} title={at.toLocaleString()} className="whitespace-nowrap">
      {now === null ? at.toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : relative(now - at.getTime())}
    </time>
  );
}
