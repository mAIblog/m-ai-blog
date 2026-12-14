import type { Highlight, ZoomKeyframe } from './types.ts';

const SOURCE = { width: 1920, height: 1080 } as const;
const DEFAULT: Omit<ZoomKeyframe, 'atSec'> = { zoom: 1, x: SOURCE.width / 2, y: SOURCE.height / 2 };

const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

/** Camera at time t (seconds into the segment): eased between keyframes, starting from the full view. */
export function cameraAt(
  keyframes: ZoomKeyframe[] | undefined,
  t: number,
): Omit<ZoomKeyframe, 'atSec'> {
  const keys = [...(keyframes ?? [])].sort((a, b) => a.atSec - b.atSec);
  if (keys.length === 0) return DEFAULT;
  const withStart = keys[0]!.atSec > 0 ? [{ atSec: 0, ...DEFAULT }, ...keys] : keys;
  if (t <= withStart[0]!.atSec) return withStart[0]!;
  for (let i = 1; i < withStart.length; i += 1) {
    const a = withStart[i - 1]!;
    const b = withStart[i]!;
    if (t <= b.atSec) {
      // Hold at "a" and move during the last 0.8 s before "b" (or the whole gap if shorter).
      const moveStart = Math.max(a.atSec, b.atSec - 0.8);
      const p = easeInOut(clamp((t - moveStart) / Math.max(b.atSec - moveStart, 1e-6), 0, 1));
      return {
        zoom: a.zoom + (b.zoom - a.zoom) * p,
        x: a.x + (b.x - a.x) * p,
        y: a.y + (b.y - a.y) * p,
      };
    }
  }
  return withStart.at(-1)!;
}

/** Scale and translation that map the 1920x1080 recording into a frame of the given size. */
export function cameraTransform(
  camera: Omit<ZoomKeyframe, 'atSec'>,
  frame: { width: number; height: number },
): { scale: number; tx: number; ty: number } {
  const scale = (frame.width / SOURCE.width) * Math.max(camera.zoom, 1);
  const tx = clamp(frame.width / 2 - camera.x * scale, frame.width - SOURCE.width * scale, 0);
  const ty = clamp(frame.height / 2 - camera.y * scale, frame.height - SOURCE.height * scale, 0);
  return { scale, tx, ty };
}

/** 0..1 visibility of a highlight at time t, with short fades. */
export function highlightOpacity(h: Highlight, t: number, fadeSec = 0.2): number {
  if (t < h.fromSec || t > h.toSec) return 0;
  return Math.min(1, (t - h.fromSec) / fadeSec, (h.toSec - t) / fadeSec);
}
