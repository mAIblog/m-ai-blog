/** One suggestion that turns `before` into `after`: the span between their common prefix and suffix. */
export function singleSuggestion(
  before: string,
  after: string,
): { rangeStart: number; rangeEnd: number; replacement: string } | null {
  if (before === after) return null;
  const max = Math.min(before.length, after.length);
  let start = 0;
  while (start < max && before[start] === after[start]) start++;
  let end = 0;
  while (end < max - start && before[before.length - 1 - end] === after[after.length - 1 - end]) {
    end++;
  }
  return {
    rangeStart: start,
    rangeEnd: before.length - end,
    replacement: after.slice(start, after.length - end),
  };
}
