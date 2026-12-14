'use client';

import { useMemo, useState } from 'react';
import {
  buildDiffRows,
  collapseRows,
  diffStats,
  diffTitle,
  type DiffMode,
  type DiffSegment,
} from './diff-lines.ts';

function Segments({ segments }: { segments: DiffSegment[] }) {
  return (
    <>
      {segments.map((s, i) =>
        s.kind === 'added' ? (
          <ins key={i}>{s.text}</ins>
        ) : s.kind === 'removed' ? (
          <del key={i}>{s.text}</del>
        ) : (
          <span key={i}>{s.text}</span>
        ),
      )}
    </>
  );
}

export function TitleDiff({ before, after }: { before: string; after: string }) {
  if (before === after) return null;
  return (
    <p className="diff-inline">
      タイトル: <Segments segments={diffTitle(before, after)} />
    </p>
  );
}

/** Unified diff of two Markdown bodies (jsdiff), with collapsible context. */
export function DiffView({
  before,
  after,
  beforeLabel,
  afterLabel,
}: {
  before: string;
  after: string;
  beforeLabel: string;
  afterLabel: string;
}) {
  const [mode, setMode] = useState<DiffMode>('word');
  const [expanded, setExpanded] = useState(false);
  const rows = useMemo(() => buildDiffRows(before, after, mode), [before, after, mode]);
  const stats = diffStats(rows);
  const visible = expanded ? rows : collapseRows(rows);

  return (
    <div className="dash-form">
      <div className="dash-row">
        <span className="dash-small dash-muted">
          {beforeLabel} → {afterLabel}
        </span>
        <span className="diff-stats">
          <span className="add">+{stats.added}</span> <span className="del">-{stats.removed}</span>
        </span>
        <label className="dash-row dash-small">
          <input
            type="checkbox"
            checked={mode === 'word'}
            onChange={(e) => setMode(e.target.checked ? 'word' : 'line')}
          />
          変更箇所を単語単位で強調
        </label>
        <label className="dash-row dash-small">
          <input
            type="checkbox"
            checked={expanded}
            onChange={(e) => setExpanded(e.target.checked)}
          />
          全文を表示
        </label>
      </div>
      {stats.added === 0 && stats.removed === 0 ? (
        <p className="dash-muted dash-small">本文に差分はありません。</p>
      ) : (
        <div className="diff">
          <table>
            <tbody>
              {visible.map((row, index) => {
                if (row.kind === 'skip') {
                  return (
                    <tr key={index} data-kind="skip">
                      <td colSpan={4}>… 変更のない {row.count} 行 …</td>
                    </tr>
                  );
                }
                if (row.kind === 'changed') {
                  return [
                    <tr key={`${index}-old`} data-kind="removed">
                      <td className="diff-no">{row.oldNumber}</td>
                      <td className="diff-no" />
                      <td className="diff-sign">-</td>
                      <td>
                        <Segments segments={row.oldSegments ?? []} />
                      </td>
                    </tr>,
                    <tr key={`${index}-new`} data-kind="added">
                      <td className="diff-no" />
                      <td className="diff-no">{row.newNumber}</td>
                      <td className="diff-sign">+</td>
                      <td>
                        <Segments segments={row.newSegments ?? []} />
                      </td>
                    </tr>,
                  ];
                }
                return (
                  <tr key={index} data-kind={row.kind}>
                    <td className="diff-no">{row.oldNumber ?? ''}</td>
                    <td className="diff-no">{row.newNumber ?? ''}</td>
                    <td className="diff-sign">
                      {row.kind === 'added' ? '+' : row.kind === 'removed' ? '-' : ' '}
                    </td>
                    <td>{row.text || ' '}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
