import { AbsoluteFill, Easing, interpolate, useCurrentFrame } from 'remotion';
import { DISPLAY_FONT, INK, INK_SOFT, PAPER, TEXT_FONT } from '../theme.ts';

interface ChapterTitleProps {
  number: number | null;
  title: string;
}

/** Section divider: chapter number in Barlow Condensed, a rule that draws in, then the heading. */
export function ChapterTitle({ number, title }: ChapterTitleProps) {
  const frame = useCurrentFrame();
  const ease = {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
    easing: Easing.out(Easing.cubic),
  } as const;
  const rule = interpolate(frame, [0, 18], [0, 1], ease);
  const text = interpolate(frame, [8, 24], [0, 1], ease);

  return (
    <AbsoluteFill style={{ backgroundColor: PAPER, justifyContent: 'center', paddingLeft: 240 }}>
      <div style={{ marginTop: -90 }}>
        {number !== null && (
          <div
            style={{
              fontFamily: DISPLAY_FONT,
              fontWeight: 300,
              fontSize: 64,
              letterSpacing: '0.12em',
              color: INK_SOFT,
              opacity: text,
            }}
          >
            CHAPTER {String(number).padStart(2, '0')}
          </div>
        )}
        <div
          style={{ width: 1100 * rule, height: 3, backgroundColor: INK, margin: '20px 0 36px' }}
        />
        <div
          style={{
            fontFamily: TEXT_FONT,
            fontWeight: 700,
            fontSize: 92,
            color: INK,
            letterSpacing: '0.04em',
            opacity: text,
            transform: `translateX(${(1 - text) * -24}px)`,
          }}
        >
          {title}
        </div>
      </div>
    </AbsoluteFill>
  );
}
