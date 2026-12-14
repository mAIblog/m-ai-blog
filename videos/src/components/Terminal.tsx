import { AbsoluteFill, useCurrentFrame, useVideoConfig } from 'remotion';
import { terminalAt } from '../lib/terminal.ts';
import type { TerminalStep } from '../lib/types.ts';
import { INK, MONO_FONT, PAPER, TERMINAL_BG } from '../theme.ts';

interface TerminalProps {
  title?: string;
  steps: TerminalStep[];
  durationInFrames: number;
}

const MAX_LINES = 17;
const COLORS = {
  prompt: '#9fd39b',
  cmd: '#f1f0ec',
  comment: '#8c9099',
  output: '#c7c9ce',
} as const;

/** A terminal window that types commands and prints their output (a re-creation, not a recording). */
export function Terminal({ title = 'zsh', steps, durationInFrames }: TerminalProps) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const lines = terminalAt(steps, frame / fps, durationInFrames / fps);
  const shown = lines.slice(-MAX_LINES);
  const last = lines.at(-1);
  const cursorOn = Math.floor(frame / 15) % 2 === 0 || Boolean(last?.typing);
  const idlePrompt = !last || last.kind === 'output';

  return (
    <AbsoluteFill style={{ backgroundColor: PAPER }}>
      <div
        style={{
          position: 'absolute',
          left: 192,
          top: 36,
          width: 1536,
          height: 864,
          borderRadius: 20,
          overflow: 'hidden',
          backgroundColor: TERMINAL_BG,
          boxShadow: '0 24px 60px rgba(43,45,49,0.28)',
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        <div
          style={{
            height: 56,
            backgroundColor: INK,
            display: 'flex',
            alignItems: 'center',
            padding: '0 24px',
            gap: 12,
          }}
        >
          {['#ed6a5e', '#f4bf4f', '#61c554'].map((c) => (
            <div key={c} style={{ width: 16, height: 16, borderRadius: 8, backgroundColor: c }} />
          ))}
          <div
            style={{
              flex: 1,
              textAlign: 'center',
              color: '#a9acb3',
              fontFamily: MONO_FONT,
              fontSize: 22,
              marginRight: 84,
            }}
          >
            {title}
          </div>
        </div>
        <div
          style={{
            flex: 1,
            padding: '28px 40px',
            fontFamily: MONO_FONT,
            fontSize: 31,
            lineHeight: 1.4,
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-all',
            overflow: 'hidden',
          }}
        >
          {shown.map((line, i) => {
            const text = [...line.text].slice(0, line.visible).join('');
            const isLast = i === shown.length - 1;
            if (line.kind === 'output') {
              return (
                <div key={i} style={{ color: COLORS.output }}>
                  {text || ' '}
                </div>
              );
            }
            return (
              <div key={i} style={{ color: line.kind === 'comment' ? COLORS.comment : COLORS.cmd }}>
                {line.kind === 'cmd' && <span style={{ color: COLORS.prompt }}>$ </span>}
                {text}
                {isLast && line.typing && <Cursor on={cursorOn} />}
              </div>
            );
          })}
          {idlePrompt && (
            <div style={{ color: COLORS.cmd }}>
              <span style={{ color: COLORS.prompt }}>$ </span>
              <Cursor on={cursorOn} />
            </div>
          )}
        </div>
      </div>
    </AbsoluteFill>
  );
}

function Cursor({ on }: { on: boolean }) {
  return (
    <span
      style={{
        display: 'inline-block',
        width: '0.6em',
        height: '1.1em',
        verticalAlign: 'text-bottom',
        backgroundColor: on ? '#f1f0ec' : 'transparent',
      }}
    />
  );
}
