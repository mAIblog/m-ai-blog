import { interpolate, useCurrentFrame, useVideoConfig } from 'remotion';
import { LEAD_SEC, subtitleChunks } from '../lib/timeline.ts';
import { INK, TEXT_FONT } from '../theme.ts';

interface SubtitleProps {
  text: string;
  /** Frames this subtitle is on screen (the segment length). */
  durationInFrames: number;
  /** Frames of narration; chunks are paced over these, the last one stays until the end. */
  speechInFrames?: number;
  color?: string;
}

/** Narration subtitle at the bottom; long text is shown one chunk at a time, timed by character count. */
export function Subtitle({ text, durationInFrames, speechInFrames, color = INK }: SubtitleProps) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const chunks = subtitleChunks(text);
  if (chunks.length === 0) return null;

  const start = Math.round(LEAD_SEC * fps);
  const span = Math.max(Math.min(speechInFrames ?? durationInFrames, durationInFrames - start), 1);
  const total = chunks.reduce((n, c) => n + [...c].length, 0);
  const lengths = chunks.map((c) => [...c].length);
  const bounds = lengths.map((_, i) => {
    const before = lengths.slice(0, i).reduce((n, l) => n + l, 0);
    return start + Math.round((before / total) * span);
  });
  let current = 0;
  for (let i = 0; i < bounds.length; i += 1) if (frame >= bounds[i]!) current = i;
  const local = frame - bounds[current]!;
  const opacity = interpolate(local, [0, 5], [0, 1], { extrapolateRight: 'clamp' });
  const fadeOut = interpolate(frame, [durationInFrames - 6, durationInFrames], [1, 0], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  return (
    <div
      style={{
        position: 'absolute',
        left: 120,
        right: 120,
        top: 914,
        height: 150,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        textAlign: 'center',
        fontFamily: TEXT_FONT,
        fontWeight: 600,
        fontSize: 44,
        lineHeight: 1.45,
        letterSpacing: '0.02em',
        color,
        opacity: opacity * fadeOut,
        transform: `translateY(${(1 - opacity) * 6}px)`,
      }}
    >
      {chunks[current]}
    </div>
  );
}
