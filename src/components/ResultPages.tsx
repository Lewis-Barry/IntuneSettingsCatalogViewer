'use client';

import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';

const PAGE_SIZE = 100;

export interface ResultWindow {
  start: number;
  end: number;
}

/** Intersect a page of settings with each section, preserving headers even
 *  when one policy or nested collection spans several pages. */
export function pageGroups<T>(groups: T[], size: (group: T) => number, page?: ResultWindow) {
  const visible: Array<ResultWindow & { group: T; count: number }> = [];
  let offset = 0;
  for (const group of groups) {
    if (page && offset >= page.end) break;
    const count = size(group);
    const start = page ? Math.max(0, page.start - offset) : 0;
    const end = page ? Math.min(count, page.end - offset) : count;
    if (start < end) visible.push({ group, count, start, end });
    offset += count;
  }
  return visible;
}

export function groupCount({ start, end, count }: ResultWindow & { count: number }) {
  return end - start === count ? count : `${start + 1}–${end} of ${count}`;
}

interface ResultPagesProps {
  results: readonly unknown[];
  total?: number;
  scrollRef?: RefObject<HTMLDivElement | null>;
  children: (page: ResultWindow) => ReactNode;
}

export default function ResultPages({ results, total = results.length, scrollRef, children }: ResultPagesProps) {
  const [previous, setPrevious] = useState(results);
  const [page, setPage] = useState(0);
  const top = useRef<HTMLElement>(null);
  if (previous !== results) {
    setPrevious(results);
    setPage(0);
  }

  useEffect(() => {
    scrollRef?.current?.scrollTo({ top: 0 });
  }, [results, scrollRef]);

  const pages = Math.ceil(total / PAGE_SIZE);
  const start = page * PAGE_SIZE;
  const end = Math.min(start + PAGE_SIZE, total);
  const go = (index: number) => {
    setPage(index);
    top.current?.focus({ preventScroll: true });
    if (scrollRef) scrollRef.current?.scrollTo({ top: 0 });
    else top.current?.scrollIntoView({ block: 'center' });
  };
  const controls = (bottom: boolean) => (
    <nav
      ref={bottom ? undefined : top}
      tabIndex={-1}
      aria-label={bottom ? 'Result pages (bottom)' : 'Result pages'}
      className="flex flex-wrap items-center justify-center gap-2 py-2 text-fluent-sm text-fluent-text-secondary focus-visible:outline-fluent-blue"
    >
      <button type="button" className="fluent-btn-secondary disabled:opacity-50" disabled={page === 0} onClick={() => go(page - 1)}>
        Previous
      </button>
      <span role={bottom ? undefined : 'status'} aria-atomic="true">
        {start + 1}–{end} of {total.toLocaleString()}
      </span>
      {!bottom && (
        <select
          aria-label="Results page"
          value={page}
          onChange={(event) => setPage(Number(event.target.value))}
          className="rounded border border-fluent-border bg-fluent-bg px-2 py-1 text-fluent-text"
        >
          {Array.from({ length: pages }, (_, i) => <option key={i} value={i}>Page {i + 1}</option>)}
        </select>
      )}
      <button type="button" className="fluent-btn-secondary disabled:opacity-50" disabled={page + 1 === pages} onClick={() => go(page + 1)}>
        Next
      </button>
    </nav>
  );

  return (
    <>
      {pages > 1 && controls(false)}
      {children({ start, end })}
      {pages > 1 && controls(true)}
    </>
  );
}
