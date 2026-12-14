import type { MarkdownIt } from 'markdown-it';

const TASK_RE = /^\[([ xX])\][ \t]/;

/** GitHub style task lists: "- [ ] todo" / "- [x] done". Checkboxes are rendered read-only. */
export function taskListPlugin(md: MarkdownIt): void {
  md.core.ruler.after('inline', 'task_list', (state) => {
    const tokens = state.tokens;
    for (let i = 2; i < tokens.length; i++) {
      const inline = tokens[i]!;
      if (inline.type !== 'inline') continue;
      if (tokens[i - 1]!.type !== 'paragraph_open') continue;
      const item = tokens[i - 2]!;
      if (item.type !== 'list_item_open') continue;
      const m = TASK_RE.exec(inline.content);
      const first = inline.children?.[0];
      if (!m || !first || first.type !== 'text' || !TASK_RE.test(first.content)) continue;

      first.content = first.content.slice(m[0].length);
      const checked = m[1] !== ' ';
      const checkbox = new state.Token('html_inline', '', 0);
      checkbox.content = `<input type="checkbox" class="task-list-item-checkbox" disabled${checked ? ' checked' : ''}> `;
      inline.children!.unshift(checkbox);
      item.attrJoin('class', 'task-list-item');

      for (let j = i - 3; j >= 0; j--) {
        const t = tokens[j]!;
        if (
          t.level === item.level - 1 &&
          (t.type === 'bullet_list_open' || t.type === 'ordered_list_open')
        ) {
          if (!String(t.attrGet('class') ?? '').includes('contains-task-list'))
            t.attrJoin('class', 'contains-task-list');
          break;
        }
      }
    }
    return true;
  });
}
