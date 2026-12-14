import {
  REVISION_DISPLAY_LEVELS,
  resolveRevisionDisplay,
  type RevisionDisplayLevel,
} from '@m-ai-blog/core';

export const LEVEL_LABELS: Record<RevisionDisplayLevel, string> = {
  off: '表示しない',
  updated: '最終更新日のみ',
  history: '更新履歴',
  diff: '更新履歴 + 差分',
};

export interface LevelOption {
  /** '' stands for null ("inherit"). */
  value: RevisionDisplayLevel | '';
  label: string;
  disabled: boolean;
}

/**
 * Select options for a blog / post level. Levels above the instance cap are shown but
 * disabled; a stored value above the cap stays visible so the UI can explain it.
 */
export function levelOptions(input: {
  allowedLevels: readonly RevisionDisplayLevel[];
  inherited: RevisionDisplayLevel;
}): LevelOption[] {
  return [
    { value: '', label: `上位に従う (現在: ${LEVEL_LABELS[input.inherited]})`, disabled: false },
    ...REVISION_DISPLAY_LEVELS.map((level) => {
      const disabled = !input.allowedLevels.includes(level);
      return {
        value: level,
        label: disabled
          ? `${LEVEL_LABELS[level]} (上限を超えるため選べません)`
          : LEVEL_LABELS[level],
        disabled,
      };
    }),
  ];
}

/** What a null value resolves to: post -> blog -> instance default, clamped to the cap. */
export function inheritedLevel(
  instance: { default: RevisionDisplayLevel; cap: RevisionDisplayLevel },
  blogLevel: RevisionDisplayLevel | null,
): RevisionDisplayLevel {
  return resolveRevisionDisplay(instance, blogLevel, null).level;
}

export function effectiveNote(effective: {
  level: RevisionDisplayLevel;
  clampedByCap: boolean;
}): string {
  return effective.clampedByCap
    ? `上限により「${LEVEL_LABELS[effective.level]}」で表示中`
    : `現在の表示: ${LEVEL_LABELS[effective.level]}`;
}

export const parseLevelValue = (value: string): RevisionDisplayLevel | null =>
  (REVISION_DISPLAY_LEVELS as readonly string[]).includes(value)
    ? (value as RevisionDisplayLevel)
    : null;
