import { Composition, type CalculateMetadataFunction, staticFile } from 'remotion';
import introNarration from '../narration/intro.json';
import setupNarration from '../narration/setup.json';
import usageNarration from '../narration/usage.json';
import introStoryboard from '../storyboard/intro.json';
import setupStoryboard from '../storyboard/setup.json';
import usageStoryboard from '../storyboard/usage.json';
import { loadFonts } from './fonts.ts';
import { buildTimeline, EMPTY_INDEX, FPS, HEIGHT, WIDTH } from './lib/timeline.ts';
import type { AssetIndex, Narration, Storyboard } from './lib/types.ts';
import { VideoComposition, type VideoProps } from './VideoComposition.tsx';

loadFonts();

const VIDEOS = [
  { id: 'Intro', narration: introNarration, storyboard: introStoryboard },
  { id: 'Usage', narration: usageNarration, storyboard: usageStoryboard },
  { id: 'Setup', narration: setupNarration, storyboard: setupStoryboard },
] as unknown as Array<{ id: string; narration: Narration; storyboard: Storyboard }>;

/** public/media/index.json is written by scripts/prepare-assets.ts; without it everything is estimated. */
async function loadIndex(signal: AbortSignal): Promise<AssetIndex> {
  try {
    const res = await fetch(staticFile('media/index.json'), { signal });
    if (!res.ok) return EMPTY_INDEX;
    return { ...EMPTY_INDEX, ...((await res.json()) as Partial<AssetIndex>) };
  } catch {
    return EMPTY_INDEX;
  }
}

const metadataFor =
  (narration: Narration): CalculateMetadataFunction<VideoProps> =>
  async ({ props, abortSignal }) => {
    const index = await loadIndex(abortSignal);
    const { entries, durationInFrames } = buildTimeline(narration, props.storyboard, index, FPS);
    // --props '{"bgm":false}' renders without music (used for the narration sync check).
    const bgm = props.bgm === false ? null : (index.bgm?.[props.storyboard.video] ?? null);
    return { durationInFrames, props: { ...props, entries, bgm } };
  };

export function RemotionRoot() {
  return (
    <>
      {VIDEOS.map(({ id, narration, storyboard }) => {
        const initial = buildTimeline(narration, storyboard);
        return (
          <Composition
            key={id}
            id={id}
            component={VideoComposition}
            width={WIDTH}
            height={HEIGHT}
            fps={FPS}
            durationInFrames={initial.durationInFrames}
            defaultProps={{ storyboard, entries: initial.entries }}
            calculateMetadata={metadataFor(narration)}
          />
        );
      })}
    </>
  );
}
