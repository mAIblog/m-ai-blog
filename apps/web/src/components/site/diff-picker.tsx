'use client';

import { useState } from 'react';

/** Picks any two published versions and opens /@handle/slug/diff/a..b. */
export function DiffPicker({ basePath, versions }: { basePath: string; versions: number[] }) {
  const latest = versions.at(-1) ?? 1;
  const [from, setFrom] = useState(Math.max(1, latest - 1));
  const [to, setTo] = useState(latest);
  if (versions.length < 2) return null;
  return (
    <form
      className="diff-picker"
      onSubmit={(e) => {
        e.preventDefault();
        if (from !== to) window.location.href = `${basePath}/diff/${from}..${to}`;
      }}
    >
      <label>
        比較元
        <select value={from} onChange={(e) => setFrom(Number(e.target.value))}>
          {versions.map((v) => (
            <option key={v} value={v}>
              リビジョン {v}
            </option>
          ))}
        </select>
      </label>
      <label>
        比較先
        <select value={to} onChange={(e) => setTo(Number(e.target.value))}>
          {versions.map((v) => (
            <option key={v} value={v}>
              リビジョン {v}
            </option>
          ))}
        </select>
      </label>
      <button type="submit" className="button" disabled={from === to}>
        差分を見る
      </button>
    </form>
  );
}
