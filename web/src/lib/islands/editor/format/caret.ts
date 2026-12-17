/**
 * Where the caret belongs after a format: past the same amount of CODE. Formatters move whitespace
 * and almost nothing else, so counting only what is not whitespace finds the character the caret
 * was next to; an added comma or bracket earlier in the file costs a column, never a line or two.
 */
export function caretAfter(before: string, offset: number, after: string): number {
  let left = 0;
  for (let i = 0; i < offset; i += 1) if (!isSpace(before.charCodeAt(i))) left += 1;
  if (left === 0) return 0;
  for (let i = 0; i < after.length; i += 1) {
    if (isSpace(after.charCodeAt(i))) continue;
    left -= 1;
    if (left === 0) return i + 1;
  }
  return after.length;
}

function isSpace(code: number): boolean {
  return code === 32 || (code >= 9 && code <= 13);
}
