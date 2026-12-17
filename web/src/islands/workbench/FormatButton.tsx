/**
 * Format Document as a button, for every surface with an editable Monaco: the code lab, the lesson
 * workbench, the codebench. The editor says what happened; the button only shows it is working, which
 * is worth showing because the first format in a language downloads its formatter.
 */
import { useState } from "preact/hooks";

import type { EditorHandle } from "../../lib/islands/editor/monaco";

const IS_MAC = typeof navigator !== "undefined" && /Mac|iP(?:hone|ad|od)/.test(navigator.platform);
const TITLE = `Format document (${IS_MAC ? "⇧⌥F" : "Shift+Alt+F"})`;

export function FormatButton({ editor, class: className }: { editor: () => EditorHandle | null; class: string }) {
  const [busy, setBusy] = useState(false);
  const format = async () => {
    const handle = editor();
    if (handle == null) return;
    setBusy(true);
    try {
      await handle.format();
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" class={className} aria-label="Format document" title={TITLE} aria-busy={busy} disabled={busy} onClick={() => void format()}>
      <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
        <path d="M4 5h16M10 10h10M10 14h10M4 19h16M4 10l3 2-3 2"></path>
      </svg>
    </button>
  );
}
