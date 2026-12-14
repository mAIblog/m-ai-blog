import {
  AbsoluteFill,
  Freeze,
  OffthreadVideo,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';
import { cameraAt, cameraTransform, highlightOpacity } from '../lib/camera.ts';
import type { Highlight, ZoomKeyframe } from '../lib/types.ts';
import {
  DISPLAY_FONT,
  FRAME,
  HIGHLIGHT,
  INK,
  INK_SOFT,
  PAPER,
  PAPER_DEEP,
  TEXT_FONT,
} from '../theme.ts';

interface ScreenRecordingProps {
  /** Path under public/ (from the asset index), or null to draw a placeholder. */
  recording: string | null;
  source: string;
  scene: string;
  offsetSec: number;
  /** Length of the recording; the last frame is held when the segment runs past it. */
  durationSec: number | null;
  playbackRate?: number;
  zoom?: ZoomKeyframe[];
  highlights?: Highlight[];
}

function Placeholder({ source, scene }: { source: string; scene: string }) {
  return (
    <AbsoluteFill
      style={{
        width: 1920,
        height: 1080,
        backgroundColor: PAPER_DEEP,
        backgroundImage:
          'repeating-linear-gradient(135deg, rgba(43,45,49,0.05) 0 2px, transparent 2px 28px)',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 24,
      }}
    >
      <div
        style={{
          fontFamily: DISPLAY_FONT,
          fontWeight: 500,
          fontSize: 120,
          color: INK,
          letterSpacing: '0.04em',
        }}
      >
        {scene}
      </div>
      <div style={{ fontFamily: TEXT_FONT, fontSize: 40, color: INK_SOFT }}>
        収録待ち: recordings/{source}.webm
      </div>
    </AbsoluteFill>
  );
}

function HighlightBox({ h, opacity, scale }: { h: Highlight; opacity: number; scale: number }) {
  const pad = 10;
  return (
    <div
      style={{
        position: 'absolute',
        left: h.x - pad,
        top: h.y - pad,
        width: h.w + pad * 2,
        height: h.h + pad * 2,
        borderRadius: 14,
        border: `${4 / scale}px solid ${HIGHLIGHT}`,
        boxShadow: `0 0 0 9999px rgba(29, 30, 33, ${0.38 * opacity})`,
        opacity,
      }}
    >
      {h.label && (
        <div
          style={{
            position: 'absolute',
            left: -4 / scale,
            top: `calc(100% + ${12 / scale}px)`,
            padding: `${8 / scale}px ${16 / scale}px`,
            borderRadius: 10 / scale,
            backgroundColor: HIGHLIGHT,
            color: INK,
            fontFamily: TEXT_FONT,
            fontWeight: 700,
            fontSize: 30 / scale,
            whiteSpace: 'nowrap',
          }}
        >
          {h.label}
        </div>
      )}
    </div>
  );
}

function HeldVideo({
  src,
  offsetSec,
  durationSec,
  playbackRate,
}: {
  src: string;
  offsetSec: number;
  durationSec: number | null;
  playbackRate: number;
}) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const start = Math.round(offsetSec * fps);
  const video = (
    <OffthreadVideo
      src={src}
      trimBefore={start}
      playbackRate={playbackRate}
      muted
      style={{ width: 1920, height: 1080 }}
    />
  );
  if (durationSec === null) return video;
  // Stay a few frames clear of the end: webm durations are not exact.
  const last = Math.max(0, Math.floor((Math.floor(durationSec * fps) - start - 3) / playbackRate));
  return frame > last ? <Freeze frame={last}>{video}</Freeze> : video;
}

/** A browser recording inside a rounded frame, with keyframed zoom and highlight boxes (both in recording pixels). */
export function ScreenRecording({
  recording,
  source,
  scene,
  offsetSec,
  durationSec,
  playbackRate = 1,
  zoom,
  highlights,
}: ScreenRecordingProps) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const t = frame / fps;
  const camera = cameraTransform(cameraAt(zoom, t), FRAME);

  return (
    <AbsoluteFill style={{ backgroundColor: PAPER }}>
      <div
        style={{
          position: 'absolute',
          left: FRAME.x,
          top: FRAME.y,
          width: FRAME.width,
          height: FRAME.height,
          borderRadius: FRAME.radius,
          overflow: 'hidden',
          backgroundColor: '#fff',
          boxShadow: '0 24px 60px rgba(43,45,49,0.22), 0 0 0 1px rgba(43,45,49,0.12)',
        }}
      >
        <div
          style={{
            position: 'absolute',
            width: 1920,
            height: 1080,
            transformOrigin: '0 0',
            transform: `translate(${camera.tx}px, ${camera.ty}px) scale(${camera.scale})`,
          }}
        >
          {recording ? (
            <HeldVideo
              src={staticFile(recording)}
              offsetSec={offsetSec}
              durationSec={durationSec}
              playbackRate={playbackRate}
            />
          ) : (
            <Placeholder source={source} scene={scene} />
          )}
          {(highlights ?? []).map((h, i) => {
            const opacity = highlightOpacity(h, t);
            return opacity > 0 ? (
              <HighlightBox key={i} h={h} opacity={opacity} scale={camera.scale} />
            ) : null;
          })}
        </div>
      </div>
    </AbsoluteFill>
  );
}
