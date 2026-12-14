import type { TerminalStep } from './types.ts';

export interface TerminalLine {
  kind: 'cmd' | 'comment' | 'output';
  text: string;
  /** Characters visible (commands and comments are typed). */
  visible: number;
  typing: boolean;
}

const TYPE_CPS = 24;
const AFTER_CMD_SEC = 0.35;
const OUTPUT_LINE_SEC = 0.1;
const AFTER_STEP_SEC = 0.45;

interface Timed {
  kind: TerminalLine['kind'];
  text: string;
  start: number;
  /** Seconds to type the line (0 for output). */
  typeSec: number;
}

/** Lays the steps out on a time axis at the natural typing speed. Returns the lines and the total length. */
function schedule(steps: TerminalStep[]): { lines: Timed[]; total: number } {
  const lines: Timed[] = [];
  let t = 0.3;
  for (const step of steps) {
    if (step.comment) {
      const typeSec = [...step.comment].length / (TYPE_CPS * 1.6);
      lines.push({ kind: 'comment', text: step.comment, start: t, typeSec });
      t += typeSec + 0.25;
    }
    if (step.cmd !== undefined) {
      const typeSec = [...step.cmd].length / TYPE_CPS;
      lines.push({ kind: 'cmd', text: step.cmd, start: t, typeSec });
      t += typeSec + AFTER_CMD_SEC;
    }
    for (const out of step.output ?? []) {
      lines.push({ kind: 'output', text: out, start: t, typeSec: 0 });
      t += OUTPUT_LINE_SEC;
    }
    t += step.pauseSec ?? AFTER_STEP_SEC;
  }
  return { lines, total: t };
}

/**
 * What the terminal shows at time t. When the steps would take longer than the
 * available time, everything is sped up so the last line lands at ~85% of it.
 */
export function terminalAt(steps: TerminalStep[], t: number, availableSec: number): TerminalLine[] {
  const { lines, total } = schedule(steps);
  const speed = total > availableSec * 0.85 ? total / (availableSec * 0.85) : 1;
  const time = t * speed;
  const result: TerminalLine[] = [];
  for (const line of lines) {
    if (time < line.start) break;
    const length = [...line.text].length;
    const visible =
      line.typeSec === 0
        ? length
        : Math.min(length, Math.floor(((time - line.start) / line.typeSec) * length));
    result.push({ kind: line.kind, text: line.text, visible, typing: visible < length });
  }
  return result;
}
