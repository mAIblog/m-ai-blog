import {
  AbsoluteFill,
  Html5Audio,
  interpolate,
  Sequence,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';
import { ChapterTitle } from './components/ChapterTitle.tsx';
import { CustomDomainDiagram } from './components/CustomDomainDiagram.tsx';
import { Ending } from './components/Ending.tsx';
import { ScreenRecording } from './components/ScreenRecording.tsx';
import { Subtitle } from './components/Subtitle.tsx';
import { Terminal } from './components/Terminal.tsx';
import { TitleCard } from './components/TitleCard.tsx';
import { LEAD_SEC } from './lib/timeline.ts';
import type { Storyboard, TimelineEntry } from './lib/types.ts';
import { PAPER } from './theme.ts';

export interface VideoProps extends Record<string, unknown> {
  storyboard: Storyboard;
  entries: TimelineEntry[];
}

function SegmentBody({ entry, storyboard }: { entry: TimelineEntry; storyboard: Storyboard }) {
  const s = entry.segment;
  switch (entry.type) {
    case 'title':
      return <TitleCard title={storyboard.title} subtitle={storyboard.subtitle} />;
    case 'chapter':
      return <ChapterTitle number={entry.chapterNumber} title={s.chapter ?? entry.text} />;
    case 'ending':
      return <Ending tagline={storyboard.ending?.tagline} note={storyboard.ending?.note} />;
    case 'terminal':
      return (
        <Terminal
          title={s.terminal?.title}
          steps={s.terminal?.steps ?? []}
          durationInFrames={entry.durationInFrames}
        />
      );
    case 'diagram':
      return <CustomDomainDiagram durationInFrames={entry.durationInFrames} />;
    case 'recording':
      return (
        <ScreenRecording
          recording={entry.recording}
          source={entry.source ?? entry.scene}
          scene={entry.scene}
          offsetSec={entry.recordingOffsetSec}
          durationSec={entry.recordingDurationSec}
          playbackRate={entry.playbackRate}
          zoom={entry.zoom}
          highlights={entry.highlights}
        />
      );
  }
}

function Segment({ entry, storyboard }: { entry: TimelineEntry; storyboard: Storyboard }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const fadeIn = entry.sceneChanged
    ? interpolate(frame, [0, 8], [0, 1], { extrapolateRight: 'clamp' })
    : 1;
  const dark = entry.type === 'ending';
  const showSubtitle = entry.segment.subtitle !== false;
  return (
    <AbsoluteFill>
      <AbsoluteFill style={{ opacity: fadeIn }}>
        <SegmentBody entry={entry} storyboard={storyboard} />
      </AbsoluteFill>
      {showSubtitle && (
        <Subtitle
          text={entry.text}
          durationInFrames={entry.durationInFrames}
          speechInFrames={Math.round(entry.speechSec * fps)}
          color={dark ? PAPER : undefined}
        />
      )}
      {entry.audio && (
        <Sequence from={Math.round(LEAD_SEC * fps)} layout="none" name={`audio ${entry.id}`}>
          <Html5Audio src={staticFile(entry.audio)} />
        </Sequence>
      )}
    </AbsoluteFill>
  );
}

export function VideoComposition({ storyboard, entries }: VideoProps) {
  return (
    <AbsoluteFill style={{ backgroundColor: PAPER }}>
      {entries.map((entry) => (
        <Sequence
          key={entry.id}
          from={entry.from}
          durationInFrames={entry.durationInFrames}
          name={`${entry.id} ${entry.scene}`}
        >
          <Segment entry={entry} storyboard={storyboard} />
        </Sequence>
      ))}
    </AbsoluteFill>
  );
}
