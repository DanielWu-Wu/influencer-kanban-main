'use client';

import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Prospect } from '@/lib/creator-prospecting';

const estimate = 93;
const overscan = 6;

// Prefix offsets let us locate a row without measuring the entire table.
// Expanded warnings, candidate emails and write progress can all change its height.
export function rowAt(offsets: number[], y: number) {
  let low = 0, high = offsets.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >>> 1;
    if (offsets[middle] <= y) low = middle;
    else high = middle - 1;
  }
  return low;
}

export function useProspectWindow(rows: Prospect[], query: string) {
  const viewport = useRef<HTMLDivElement>(null);
  const [heights] = useState(() => new Map<string, number>());
  const [revision, measure] = useState(0);
  const [range, setRange] = useState({ start: 0, end: 18 });
  const [focusedId, setFocusedId] = useState<string>();
  const enabled = rows.length > 60;
  const offsets = useMemo(() => {
    const values = [0];
    if (enabled) for (const row of rows) values.push(values[values.length - 1] + (heights.get(row.id) ?? estimate));
    return values;
    // The size map is updated in batches by ResizeObserver.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, enabled, heights, revision]);

  useLayoutEffect(() => {
    if (viewport.current) viewport.current.scrollTop = 0;
  }, [query]);

  useLayoutEffect(() => {
    const box = viewport.current;
    if (!box || !enabled) return;
    const update = () => {
      if (!box.clientHeight) return;
      const start = Math.max(0, rowAt(offsets, box.scrollTop - 40) - overscan);
      const end = Math.min(rows.length, rowAt(offsets, box.scrollTop + box.clientHeight) + overscan + 1);
      setRange(old => old.start === start && old.end === end ? old : { start, end });
    };
    update();
    box.addEventListener('scroll', update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(box);
    return () => {
      box.removeEventListener('scroll', update);
      observer.disconnect();
    };
  }, [enabled, offsets, rows.length]);

  const start = enabled ? Math.min(range.start, rows.length - 1) : 0;
  const end = enabled ? Math.min(rows.length, Math.max(start + 1, range.end)) : rows.length;
  const focus = enabled && focusedId ? rows.findIndex(row => row.id === focusedId) : -1;
  useLayoutEffect(() => {
    const box = viewport.current;
    if (!box || !enabled) return;
    const observer = new ResizeObserver(entries => {
      if (!box.clientHeight) return;
      const anchor = rowAt(offsets, box.scrollTop);
      let shift = 0, changed = false;
      for (const entry of entries) {
        const index = Number((entry.target as HTMLElement).dataset.rowIndex);
        const height = entry.borderBoxSize?.[0]?.blockSize || entry.target.getBoundingClientRect().height;
        if (!height || !rows[index]) continue;
        const id = rows[index].id;
        const difference = height - (heights.get(id) ?? estimate);
        if (Math.abs(difference) < 0.5) continue;
        heights.set(id, height);
        changed = true;
        if (index < anchor) shift += difference;
      }
      if (changed) {
        if (shift) box.scrollTop += shift;
        measure(n => n + 1);
      }
    });
    box.querySelectorAll('tr[data-row-index]').forEach(row => observer.observe(row));
    return () => observer.disconnect();
  }, [enabled, start, end, focus, rows, heights, offsets]);

  // Keep the active editor mounted while scrolling, without mounting intervening rows.
  const indices = Array.from({ length: end - start }, (_, i) => start + i);
  if (focus >= 0 && focus < start) indices.unshift(focus);
  if (focus >= end) indices.push(focus);
  const items = indices.map((index, i) => ({
    prospect: rows[index], index,
    gap: enabled ? offsets[index] - offsets[i ? indices[i - 1] + 1 : 0] : 0,
  }));
  const tail = enabled ? offsets[rows.length] - offsets[indices[indices.length - 1] + 1] : 0;
  return { viewport, items, tail, setFocusedId, enabled };
}
