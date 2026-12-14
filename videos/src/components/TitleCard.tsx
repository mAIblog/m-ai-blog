import { AbsoluteFill, interpolate, useCurrentFrame } from 'remotion';
import { INK, INK_SOFT, PAPER, TEXT_FONT } from '../theme.ts';
import { Logo } from './Logo.tsx';

interface TitleCardProps {
  title?: string;
  subtitle?: string;
}

/** Opening card: the logo reveal, then the video title under a thin rule. */
export function TitleCard({ title, subtitle }: TitleCardProps) {
  const frame = useCurrentFrame();
  const textIn = interpolate(frame, [46, 62], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const rule = interpolate(frame, [40, 64], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  return (
    <AbsoluteFill
      style={{ backgroundColor: PAPER, alignItems: 'center', justifyContent: 'center' }}
    >
      <div
        style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', marginTop: -80 }}
      >
        <Logo width={880} animate delay={4} />
        <div
          style={{
            width: 880 * rule,
            height: 2,
            backgroundColor: INK,
            opacity: 0.85,
            marginTop: 56,
            marginBottom: 40,
          }}
        />
        {title && (
          <div
            style={{
              fontFamily: TEXT_FONT,
              fontWeight: 700,
              fontSize: 64,
              color: INK,
              letterSpacing: '0.08em',
              opacity: textIn,
              transform: `translateY(${(1 - textIn) * 10}px)`,
            }}
          >
            {title}
          </div>
        )}
        {subtitle && (
          <div
            style={{
              fontFamily: TEXT_FONT,
              fontSize: 34,
              color: INK_SOFT,
              marginTop: 18,
              opacity: textIn,
            }}
          >
            {subtitle}
          </div>
        )}
      </div>
    </AbsoluteFill>
  );
}
