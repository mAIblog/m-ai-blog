import { AbsoluteFill, interpolate, useCurrentFrame } from 'remotion';
import { PAPER, INK, TEXT_FONT } from '../theme.ts';
import { Logo } from './Logo.tsx';

interface EndingProps {
  tagline?: string;
  note?: string;
}

/** Closing card on the dark ink background with the inverse logo. */
export function Ending({ tagline, note }: EndingProps) {
  const frame = useCurrentFrame();
  const fade = interpolate(frame, [0, 14], [0, 1], { extrapolateRight: 'clamp' });
  const textIn = interpolate(frame, [40, 56], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  return (
    <AbsoluteFill
      style={{
        backgroundColor: INK,
        alignItems: 'center',
        justifyContent: 'center',
        opacity: fade,
      }}
    >
      <div
        style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', marginTop: -60 }}
      >
        <Logo width={720} color={PAPER} animate delay={6} />
        {tagline && (
          <div
            style={{
              fontFamily: TEXT_FONT,
              fontWeight: 600,
              fontSize: 46,
              color: PAPER,
              marginTop: 64,
              letterSpacing: '0.06em',
              opacity: textIn,
            }}
          >
            {tagline}
          </div>
        )}
        {note && (
          <div
            style={{
              fontFamily: TEXT_FONT,
              fontSize: 28,
              color: PAPER,
              opacity: textIn * 0.7,
              marginTop: 20,
            }}
          >
            {note}
          </div>
        )}
      </div>
    </AbsoluteFill>
  );
}
