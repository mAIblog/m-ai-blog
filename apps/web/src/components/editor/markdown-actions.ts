/** Textarea content plus selection; every action returns the next state. */
export interface TextState {
  value: string;
  start: number;
  end: number;
}

export type ToolbarAction = 'heading' | 'bold' | 'link' | 'code' | 'message' | 'details';

const replaceRange = (
  state: TextState,
  from: number,
  to: number,
  text: string,
  select: [number, number],
): TextState => ({
  value: state.value.slice(0, from) + text + state.value.slice(to),
  start: from + select[0],
  end: from + select[1],
});

/** Replaces the selection with text and puts the caret after it. */
export function insertText(state: TextState, text: string): TextState {
  return replaceRange(state, state.start, state.end, text, [text.length, text.length]);
}

function wrapInline(state: TextState, marker: string, placeholder: string): TextState {
  const { value, start, end } = state;
  const before = value.slice(Math.max(0, start - marker.length), start);
  const after = value.slice(end, end + marker.length);
  if (start !== end && before === marker && after === marker) {
    // Toggle off when the selection is already wrapped.
    return {
      value:
        value.slice(0, start - marker.length) +
        value.slice(start, end) +
        value.slice(end + marker.length),
      start: start - marker.length,
      end: end - marker.length,
    };
  }
  const selected = value.slice(start, end) || placeholder;
  return replaceRange(state, start, end, marker + selected + marker, [
    marker.length,
    marker.length + selected.length,
  ]);
}

const lineStartOf = (value: string, index: number): number =>
  value.lastIndexOf('\n', index - 1) + 1;

/** Cycles the current line through "## ", "### " and plain text. */
function toggleHeading(state: TextState): TextState {
  const lineStart = lineStartOf(state.value, state.start);
  const rest = state.value.slice(lineStart);
  const match = /^(#{1,6}) /.exec(rest);
  const current = match?.[1]?.length ?? 0;
  const nextLevel = current === 0 ? 2 : current === 2 ? 3 : 0;
  const removed = match ? match[0].length : 0;
  const prefix = nextLevel ? `${'#'.repeat(nextLevel)} ` : '';
  const delta = prefix.length - removed;
  return {
    value: state.value.slice(0, lineStart) + prefix + rest.slice(removed),
    start: Math.max(lineStart + prefix.length, state.start + delta),
    end: Math.max(lineStart + prefix.length, state.end + delta),
  };
}

/** Inserts a block on its own lines, separated from surrounding text by blank lines. */
export function insertBlock(state: TextState, block: string, select?: [number, number]): TextState {
  const before = state.value.slice(0, state.start);
  const after = state.value.slice(state.end);
  const lead =
    before === '' ? '' : before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
  const trail =
    after === '' ? '\n' : after.startsWith('\n\n') ? '' : after.startsWith('\n') ? '\n' : '\n\n';
  const text = lead + block + trail;
  const sel: [number, number] = select
    ? [lead.length + select[0], lead.length + select[1]]
    : [lead.length + block.length, lead.length + block.length];
  return replaceRange(state, state.start, state.end, text, sel);
}

function container(state: TextState, opener: string, placeholder: string): TextState {
  const selected = state.value.slice(state.start, state.end) || placeholder;
  const block = `${opener}\n${selected}\n:::`;
  return insertBlock(state, block, [opener.length + 1, opener.length + 1 + selected.length]);
}

function code(state: TextState): TextState {
  const selected = state.value.slice(state.start, state.end);
  if (selected.includes('\n')) {
    return insertBlock(state, `\`\`\`\n${selected}\n\`\`\``, [4, 4 + selected.length]);
  }
  return wrapInline(state, '`', 'code');
}

function link(state: TextState): TextState {
  const selected = state.value.slice(state.start, state.end);
  const isUrl = /^https?:\/\/\S+$/.test(selected);
  const text = isUrl ? 'リンク' : selected || 'リンク';
  const url = isUrl ? selected : 'https://';
  const inserted = `[${text}](${url})`;
  // Select the URL part when the text was given, otherwise the text.
  const sel: [number, number] =
    selected && !isUrl ? [text.length + 3, text.length + 3 + url.length] : [1, 1 + text.length];
  return replaceRange(state, state.start, state.end, inserted, sel);
}

export function applyToolbarAction(state: TextState, action: ToolbarAction): TextState {
  switch (action) {
    case 'heading':
      return toggleHeading(state);
    case 'bold':
      return wrapInline(state, '**', '強調');
    case 'link':
      return link(state);
    case 'code':
      return code(state);
    case 'message':
      return container(state, ':::message', 'メッセージ');
    case 'details':
      return container(state, ':::details タイトル', '内容');
  }
}

/** Markdown for an uploaded image; brackets in the alt text are dropped. */
export function imageMarkdown(url: string, filename: string | null): string {
  const alt = (filename ?? '').replace(/\.[a-z0-9]+$/i, '').replace(/[[\]]/g, '');
  return `![${alt}](${url})`;
}

/** Placeholder shown while an image uploads; unique so it can be replaced later. */
export const uploadPlaceholder = (id: string, filename: string): string =>
  `![アップロード中: ${filename.replace(/[[\]]/g, '')}](uploading:${id})`;
