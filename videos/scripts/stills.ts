// Renders a few stills of every composition to out/stills/ for a visual check.
// Usage: node scripts/stills.ts [Intro|Usage|Setup ...] [--all]   (--all: one still per segment)
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundle } from '@remotion/bundler';
import { renderStill, selectComposition } from '@remotion/renderer';
import type { TimelineEntry } from '../src/lib/types.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const all = args.includes('--all');
const ids = args.filter((a) => !a.startsWith('--'));
const compositions = ids.length > 0 ? ids : ['Intro', 'Usage', 'Setup'];
const outDir = join(root, 'out', 'stills');
mkdirSync(outDir, { recursive: true });

const serveUrl = await bundle({
  entryPoint: join(root, 'src', 'index.ts'),
  publicDir: join(root, 'public'),
});

for (const id of compositions) {
  const composition = await selectComposition({ serveUrl, id, inputProps: {} });
  const entries = (composition.props as { entries: TimelineEntry[] }).entries;
  // One still per segment type (first occurrence), or every segment with --all.
  const seen = new Set<string>();
  const picked = entries.filter((e) => {
    if (all) return true;
    const key =
      e.type === 'recording' ? `recording:${e.recording ? 'file' : 'placeholder'}` : e.type;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  for (const entry of picked) {
    // Late enough for the reveal animations, early enough to stay inside the segment.
    const frame =
      entry.from + Math.min(entry.durationInFrames - 1, Math.round(entry.durationInFrames * 0.7));
    const output = join(outDir, `${id}-${entry.id}-${entry.scene}.png`);
    await renderStill({ composition, serveUrl, output, frame, inputProps: {} });
    console.log(`${id} frame ${frame} (${entry.id} ${entry.type}) -> ${output}`);
  }
  console.log(
    `${id}: ${composition.durationInFrames} frames (${(composition.durationInFrames / composition.fps).toFixed(1)} s)`,
  );
}
