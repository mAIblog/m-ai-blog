import { useId } from 'react';
import { Easing, interpolate, spring, useCurrentFrame, useVideoConfig } from 'remotion';
import {
  AI_OFFSET,
  AI_PATH,
  BAND,
  BLOG_OFFSET_X,
  BLOG_PATH,
  LOGO_VIEWBOX,
  M_PATH,
} from '../brand/logo-paths.ts';
import { INK } from '../theme.ts';

interface LogoProps {
  width: number;
  color?: string;
  /** Plays the reveal (band slides open, AI is cut out of it). Without it the logo is static. */
  animate?: boolean;
  /** Frame (relative to the parent sequence) where the reveal starts. */
  delay?: number;
}

export function Logo({ width, color = INK, animate = false, delay = 0 }: LogoProps) {
  const frame = useCurrentFrame() - delay;
  const { fps } = useVideoConfig();
  const maskId = `ai-cut-${useId().replace(/[^a-zA-Z0-9-]/g, '')}`;

  const appear = animate
    ? interpolate(frame, [0, 12], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' })
    : 1;
  const open = animate
    ? spring({ frame: frame - 10, fps, config: { damping: 200, mass: 0.9 }, durationInFrames: 26 })
    : 1;
  const cut = animate
    ? interpolate(frame, [30, 46], [0, 1], {
        extrapolateLeft: 'clamp',
        extrapolateRight: 'clamp',
        easing: Easing.out(Easing.cubic),
      })
    : 1;
  const lift = animate ? interpolate(appear, [0, 1], [14, 0]) : 0;

  const bandWidth = BAND.width * open;
  const blogX = BLOG_OFFSET_X - (BAND.width - bandWidth);
  const { x, y, width: vw, height: vh } = LOGO_VIEWBOX;

  return (
    <svg
      viewBox={`${x} ${y} ${vw} ${vh}`}
      width={width}
      height={(width * vh) / vw}
      role="img"
      aria-label="mAIblog"
      style={{ overflow: 'visible', opacity: appear, transform: `translateY(${lift}px)` }}
    >
      <defs>
        <mask id={maskId} maskUnits="userSpaceOnUse" x={0} y={BAND.y} width={280} height={90}>
          <rect x={0} y={BAND.y} width={280} height={90} fill="#fff" />
          <path
            transform={`translate(${AI_OFFSET.x},${AI_OFFSET.y + (1 - cut) * 6})`}
            d={AI_PATH}
            fill="#000"
            fillOpacity={cut}
          />
        </mask>
      </defs>
      <g fill={color}>
        <path d={M_PATH} />
        <rect
          x={BAND.x}
          y={BAND.y}
          width={Math.max(bandWidth, 0.001)}
          height={BAND.height}
          mask={`url(#${maskId})`}
        />
        <path transform={`translate(${blogX},0)`} d={BLOG_PATH} />
      </g>
    </svg>
  );
}
