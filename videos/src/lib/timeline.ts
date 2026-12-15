import type {
  AssetIndex,
  Box,
  Highlight,
  HighlightInput,
  ZoomKeyframe,
  ZoomKeyframeInput,
  Narration,
  Storyboard,
  StoryboardSegment,
  TimelineEntry,
  VideoId,
} from './types.ts';

export const FPS = 30;
export const WIDTH = 1920;
export const HEIGHT = 1080;

/** Silence before the narration starts and after it ends, per segment. */
export const LEAD_SEC = 0.25;
export const TAIL_SEC = 0.35;

const CHARS_PER_SEC = 7;
const ESTIMATE_EXTRA_SEC = 0.4;

export const EMPTY_INDEX: AssetIndex = { durations: {}, audio: {}, recordings: {} };

/** Japanese narration runs about 7 characters per second. */
export const estimateDurationSec = (text: string): number =>
  [...text.replace(/\s+/g, '')].length / CHARS_PER_SEC + ESTIMATE_EXTRA_SEC;

export const sourceOf = (video: VideoId, segment: StoryboardSegment): string =>
  segment.source ?? `${video}/${segment.scene}`;

const PAD = 12;

/** Replaces box names with the recorder's coordinates; entries that cannot be resolved are dropped. */
export function resolveBoxes(
  segment: StoryboardSegment,
  boxes: Record<string, Box> | undefined,
  /** Segment time at which a recorder mark shows; undefined drops entries tied to that mark. */
  markAt: (mark: string) => number | undefined = () => undefined,
): { zoom: ZoomKeyframe[]; highlights: Highlight[] } {
  const find = (name: string | undefined): Box | undefined => (name ? boxes?.[name] : undefined);
  const shiftOf = (mark: string | undefined): number | undefined =>
    mark === undefined ? 0 : markAt(mark);
  const zoom = (segment.zoom ?? []).flatMap((k: ZoomKeyframeInput): ZoomKeyframe[] => {
    const shift = shiftOf(k.mark);
    if (shift === undefined) return [];
    const atSec = Math.max(0, k.atSec + shift);
    const box = find(k.box);
    if (box) return [{ atSec, zoom: k.zoom, x: box.x + box.w / 2, y: box.y + box.h / 2 }];
    return k.x !== undefined && k.y !== undefined ? [{ atSec, zoom: k.zoom, x: k.x, y: k.y }] : [];
  });
  const highlights = (segment.highlights ?? []).flatMap((input: HighlightInput): Highlight[] => {
    const shift = shiftOf(input.mark);
    if (shift === undefined) return [];
    const { box: name, mark: _mark, ...fields } = input;
    const h = { ...fields, fromSec: fields.fromSec + shift, toSec: fields.toSec + shift };
    const rest = { fromSec: h.fromSec, toSec: h.toSec, ...(h.label && { label: h.label }) };
    const box = find(name);
    if (box)
      return [{ ...rest, x: box.x - PAD, y: box.y - PAD, w: box.w + PAD * 2, h: box.h + PAD * 2 }];
    const { x, y, w, h: height } = h;
    return x !== undefined && y !== undefined && w !== undefined && height !== undefined
      ? [{ ...rest, x, y, w, h: height }]
      : [];
  });
  return { zoom, highlights };
}

/** Lists problems that would make the storyboard and the narration disagree. */
export function validateStoryboard(narration: Narration, storyboard: Storyboard): string[] {
  const problems: string[] = [];
  const known = new Set(narration.segments.map((s) => s.id));
  const ids = storyboard.segments.map((s) => s.id);
  for (const s of narration.segments) {
    if (!ids.includes(s.id)) problems.push(`${storyboard.video}: no storyboard entry for ${s.id}`);
  }
  for (const id of ids) {
    if (!known.has(id)) problems.push(`${storyboard.video}: ${id} is not in the narration`);
  }
  if (new Set(ids).size !== ids.length) problems.push(`${storyboard.video}: duplicate segment ids`);
  const order = narration.segments.map((s) => s.id).filter((id) => ids.includes(id));
  if (order.join() !== ids.filter((id) => known.has(id)).join()) {
    problems.push(`${storyboard.video}: storyboard order differs from the narration`);
  }
  for (const s of storyboard.segments) {
    if (s.type === 'terminal' && !s.terminal)
      problems.push(`${s.id}: terminal segment without steps`);
    if (s.type === 'diagram' && !s.diagram)
      problems.push(`${s.id}: diagram segment without a diagram`);
    for (const k of s.zoom ?? []) {
      if (k.zoom < 1) problems.push(`${s.id}: zoom below 1`);
    }
    for (const h of s.highlights ?? []) {
      if (h.toSec <= h.fromSec) problems.push(`${s.id}: highlight ends before it starts`);
      if (!h.box && [h.x, h.y, h.w, h.h].some((v) => v === undefined)) {
        problems.push(`${s.id}: highlight needs a box name or x, y, w, h`);
      }
    }
    for (const k of s.zoom ?? []) {
      if (!k.box && (k.x === undefined || k.y === undefined)) {
        problems.push(`${s.id}: zoom keyframe needs a box name or x, y`);
      }
    }
  }
  return problems;
}

export function buildTimeline(
  narration: Narration,
  storyboard: Storyboard,
  index: AssetIndex = EMPTY_INDEX,
  fps: number = FPS,
): { entries: TimelineEntry[]; durationInFrames: number } {
  const problems = validateStoryboard(narration, storyboard);
  if (problems.length > 0) throw new Error(problems.join('\n'));

  const video = storyboard.video;
  const texts = new Map(narration.segments.map((s) => [s.id, s.text]));
  const captions = new Map(narration.segments.map((s) => [s.id, s.caption ?? s.text]));
  const durations = index.durations[video] ?? {};
  const audio = index.audio[video] ?? {};
  const lastOffset = new Map<string, number>();

  const entries: TimelineEntry[] = [];
  let from = 0;
  let previousScene: string | null = null;
  let chapter = 0;
  for (const segment of storyboard.segments) {
    const text = texts.get(segment.id) ?? '';
    const known = durations[segment.id];
    const speechSec = typeof known === 'number' && known > 0 ? known : estimateDurationSec(text);
    const durationSec = Math.max(speechSec + LEAD_SEC + TAIL_SEC, segment.minSec ?? 0);
    const durationInFrames = Math.ceil(durationSec * fps);

    const isRecording = segment.type === 'recording';
    const source = isRecording ? sourceOf(video, segment) : null;
    const mark =
      source && segment.offsetMark ? index.marks?.[source]?.[segment.offsetMark] : undefined;
    const recordingOffsetSec = source
      ? Math.max(
          0,
          mark !== undefined
            ? mark + (segment.offsetSec ?? 0)
            : (segment.offsetSec ?? lastOffset.get(source) ?? 0),
        )
      : 0;
    const playbackRate = segment.playbackRate ?? 1;
    if (source)
      lastOffset.set(source, recordingOffsetSec + (durationInFrames / fps) * playbackRate);
    const marks = source ? index.marks?.[source] : undefined;
    const markAt = (label: string) => {
      const at = marks?.[label];
      return at === undefined ? undefined : (at - recordingOffsetSec) / playbackRate;
    };

    const sceneKey = source ?? `${segment.type}:${segment.scene}`;
    if (segment.type === 'chapter') chapter += 1;

    entries.push({
      id: segment.id,
      text,
      caption: captions.get(segment.id) ?? text,
      scene: segment.scene,
      type: segment.type,
      from,
      durationInFrames,
      durationSec: durationInFrames / fps,
      durationSource: typeof known === 'number' && known > 0 ? 'manifest' : 'estimate',
      speechSec,
      audio: audio[segment.id] ?? null,
      source,
      recording: source ? (index.recordings[source] ?? null) : null,
      recordingOffsetSec,
      recordingDurationSec: source ? (index.recordingDurations?.[source] ?? null) : null,
      playbackRate,
      sceneChanged: sceneKey !== previousScene,
      chapterNumber: segment.type === 'chapter' ? chapter : null,
      ...resolveBoxes(segment, source ? index.boxes?.[source] : undefined, markAt),
      segment,
    });
    previousScene = sceneKey;
    from += durationInFrames;
  }
  return { entries, durationInFrames: Math.max(from, 1) };
}

/** Splits narration into subtitle lines: one sentence each, long sentences broken at a comma near the middle. */
export function subtitleChunks(text: string, maxChars = 38): string[] {
  const sentences =
    text
      .match(/[^。！？]+[。！？]?/g)
      ?.map((s) => s.trim())
      .filter(Boolean) ?? [];
  const chunks: string[] = [];
  const split = (s: string) => {
    if ([...s].length <= maxChars) {
      chunks.push(s);
      return;
    }
    const middle = s.length / 2;
    let best = -1;
    for (let i = 0; i < s.length - 1; i += 1) {
      if (s[i] === '、' && (best < 0 || Math.abs(i - middle) < Math.abs(best - middle))) best = i;
    }
    if (best < 0) {
      chunks.push(s);
      return;
    }
    split(s.slice(0, best + 1));
    split(s.slice(best + 1));
  };
  for (const s of sentences) split(s);
  return chunks;
}
