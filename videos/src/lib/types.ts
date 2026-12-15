export const VIDEO_IDS = ['intro', 'usage', 'setup'] as const;
export type VideoId = (typeof VIDEO_IDS)[number];

export type SegmentType = 'title' | 'chapter' | 'recording' | 'terminal' | 'diagram' | 'ending';

/** Zoom target: center point in recording pixels (1920x1080) and zoom factor, at a time relative to the segment start. */
export interface ZoomKeyframe {
  atSec: number;
  zoom: number;
  x: number;
  y: number;
}

/** A rectangle in recording pixels. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** In the storyboard, a zoom target can name a box captured by the recorder instead of x/y. */
export type ZoomKeyframeInput = Omit<ZoomKeyframe, 'x' | 'y'> &
  Partial<Pick<ZoomKeyframe, 'x' | 'y'>> & { box?: string; mark?: string };

/** A rectangle in recording pixels that is outlined (and the rest dimmed) between fromSec and toSec. */
export interface Highlight extends Box {
  fromSec: number;
  toSec: number;
  label?: string;
}

/** In the storyboard, a highlight can name a box captured by the recorder (<scene>.boxes.json) instead of x/y/w/h. */
export type HighlightInput = Omit<Highlight, keyof Box> &
  Partial<Box> & {
    box?: string;
    /** Times count from this recorder mark instead of the segment start. */
    mark?: string;
  };

export interface TerminalStep {
  /** Typed after the prompt. */
  cmd?: string;
  /** Shown as a dimmed "# ..." line, typed like a command. */
  comment?: string;
  output?: string[];
  pauseSec?: number;
}

export interface StoryboardSegment {
  id: string;
  scene: string;
  type: SegmentType;
  /** Chapter heading for type "chapter" (defaults to the narration text). */
  chapter?: string;
  /** Recording to use, as "<video>/<scene>" (defaults to "<this video>/<scene>"). */
  source?: string;
  /**
   * Where in the recording this segment starts: a mark written by the recorder
   * (recordings/<video>/<scene>.marks.json) plus offsetSec, or offsetSec alone.
   * Defaults to continuing the previous segment of the same source.
   */
  offsetMark?: string;
  offsetSec?: number;
  /** Plays the recording faster (or slower) in this segment. Defaults to 1. */
  playbackRate?: number;
  minSec?: number;
  zoom?: ZoomKeyframeInput[];
  highlights?: HighlightInput[];
  terminal?: { title?: string; steps: TerminalStep[] };
  /** Which animated diagram a "diagram" segment draws. */
  diagram?: 'custom-domain';
  /** Set false to hide the subtitle for this segment. */
  subtitle?: boolean;
  note?: string;
}

export interface Storyboard {
  video: VideoId;
  title?: string;
  subtitle?: string;
  ending?: { tagline?: string; note?: string };
  segments: StoryboardSegment[];
}

export interface Narration {
  title: string;
  /** text is what is read aloud; caption, when set, is what the subtitle shows instead. */
  segments: Array<{ id: string; text: string; caption?: string; file?: string }>;
}

/** Written by scripts/prepare-assets.ts to public/media/index.json. Paths are relative to public/. */
export interface AssetIndex {
  durations: Partial<Record<string, Record<string, number>>>;
  audio: Partial<Record<string, Record<string, string>>>;
  recordings: Record<string, string>;
  /** Length of each recording in seconds, by source. */
  recordingDurations?: Record<string, number>;
  /** Marks (label -> seconds) written by the recorder, by source. */
  marks?: Record<string, Record<string, number>>;
  /** Element boxes (name -> rectangle) captured by the recorder, by source. */
  boxes?: Record<string, Record<string, Box>>;
  /** Background music by video (made by scripts/make-bgm.ts). */
  bgm?: Partial<Record<string, string>>;
}

export interface TimelineEntry {
  id: string;
  text: string;
  /** Subtitle text: the narration's caption, or its text. */
  caption: string;
  scene: string;
  type: SegmentType;
  from: number;
  durationInFrames: number;
  durationSec: number;
  durationSource: 'manifest' | 'estimate';
  /** Length of the narration itself (the segment can run longer through minSec). */
  speechSec: number;
  audio: string | null;
  /** "<video>/<scene>" for recording segments. */
  source: string | null;
  recording: string | null;
  recordingOffsetSec: number;
  recordingDurationSec: number | null;
  playbackRate: number;
  sceneChanged: boolean;
  chapterNumber: number | null;
  /** Zoom keyframes and highlights with boxes resolved to coordinates (unresolvable ones dropped). */
  zoom: ZoomKeyframe[];
  highlights: Highlight[];
  segment: StoryboardSegment;
}
