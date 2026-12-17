/**
 * "Format Document" on an editor: the F1 palette, the right-click menu, ⇧⌥F, and whatever button a
 * page adds. What happened is said INSIDE the editor, at the caret or at the line the formatter
 * refused, so every page that mounts one gets the same words without building a place to put them.
 */
import type * as monaco from "monaco-editor";

import * as log from "../../log";
import { caretAfter } from "./format/caret";
import { canFormat, formatSource } from "./format";

/** Past this a format is slow enough to need saying: the first in a language downloads it. */
const SLOW_MS = 400;
const MARKERS = "synapse.format";

export interface FormatTarget {
  /** The fence language of the buffer now: one editor serves several. */
  language: () => string;
  /** The reader's own indent width, or null to keep the width the code is written in. */
  tabSize: () => number | null;
  /** Told once a format has changed the buffer, however it was asked for. */
  onFormatted?: () => void;
}

/** The message bubble Monaco shows for "Cannot edit in read-only editor", reached by its id. */
interface Messages extends monaco.editor.IEditorContribution {
  showMessage(text: string, at: monaco.IPosition): void;
}

export function installFormat(
  api: typeof monaco,
  editor: monaco.editor.IStandaloneCodeEditor,
  target: FormatTarget,
): () => Promise<void> {
  let busy = false;

  const say = (text: string, at: monaco.IPosition | null = editor.getPosition()) => {
    const position = at ?? { lineNumber: 1, column: 1 };
    editor.revealPositionInCenterIfOutsideViewport(position);
    editor.getContribution<Messages>("editor.contrib.messageController")?.showMessage(text, position);
  };

  const format = async () => {
    const model = editor.getModel();
    const language = target.language();
    if (busy || model == null || editor.getOption(api.editor.EditorOption.readOnly) || !canFormat(language)) return;
    busy = true;
    // The bubble closes when the editor loses focus, and a click on a button has just taken it.
    editor.focus();
    api.editor.setModelMarkers(model, MARKERS, []);
    const source = model.getValue(api.editor.EndOfLinePreference.LF);
    const version = model.getVersionId();
    const slow = setTimeout(() => say("Formatting…"), SLOW_MS);
    log.info(`format: ${language} (${source.length} chars)`);
    try {
      const outcome = await formatSource(source, language, target.tabSize() ?? writtenIndent(model));
      clearTimeout(slow);
      if (editor.getModel() !== model) return;
      log.debug(`format: ${language} ${outcome.kind}`);
      // Whatever arrived belongs to a buffer that is gone, and would overwrite what replaced it.
      if (model.getVersionId() !== version || target.language() !== language) {
        return say("The code changed while it was being formatted.");
      }
      if (outcome.kind === "unchanged") return say("Already formatted.");
      if (outcome.kind === "rejected") return reject(model, outcome.reason, outcome.line, outcome.column);
      replace(model, source, outcome.source);
      target.onFormatted?.();
      say("Formatted.");
    } catch (error) {
      clearTimeout(slow);
      const message = error instanceof Error ? error.message : String(error);
      log.warn(`format: ${language} failed: ${message}`);
      if (editor.getModel() === model) say(`Could not format: ${message}`);
    } finally {
      busy = false;
    }
  };

  /** One undoable edit that leaves the caret on the same code and the page where it was. */
  const replace = (model: monaco.editor.ITextModel, before: string, after: string) => {
    const caret = editor.getPosition();
    const offset = caret == null ? 0 : beforeCaret(model, caret).length;
    const top = editor.getScrollTop();
    editor.pushUndoStop();
    editor.executeEdits(MARKERS, [{ range: model.getFullModelRange(), text: after }]);
    editor.pushUndoStop();
    editor.setPosition(model.getPositionAt(caretAfter(before, offset, after)));
    editor.setScrollTop(top);
  };

  const beforeCaret = (model: monaco.editor.ITextModel, at: monaco.IPosition) =>
    model.getValueInRange(new api.Range(1, 1, at.lineNumber, at.column), api.editor.EndOfLinePreference.LF);

  /**
   * The span a squiggle covers: the word at `column`, one character when that is punctuation, the
   * last character when the error sits past the end of the line, and the whole line when the
   * formatter named no column.
   */
  const span = (model: monaco.editor.ITextModel, line: number, column: number | null) => {
    const last = model.getLineMaxColumn(line);
    if (column == null) return { start: model.getLineFirstNonWhitespaceColumn(line) || 1, end: last };
    const at = Math.min(Math.max(column, 1), Math.max(last - 1, 1));
    const word = model.getWordAtPosition({ lineNumber: line, column: at });
    if (word != null && word.startColumn <= at && at < word.endColumn) return { start: word.startColumn, end: word.endColumn };
    return { start: at, end: Math.min(at + 1, Math.max(last, at + 1)) };
  };

  const reject = (model: monaco.editor.ITextModel, reason: string, line: number | null, column: number | null) => {
    if (line == null) return say(`Not formatted: ${reason}`);
    // The squiggle outlives the bubble, which goes at the next caret move.
    const { start, end } = span(model, line, column);
    api.editor.setModelMarkers(model, MARKERS, [
      {
        severity: api.MarkerSeverity.Error,
        message: reason,
        startLineNumber: line,
        startColumn: start,
        endLineNumber: line,
        endColumn: end,
      },
    ]);
    say(`Not formatted. Line ${line}: ${reason}`, { lineNumber: line, column: start });
  };

  editor.onDidChangeModelContent(() => {
    const model = editor.getModel();
    if (model != null) api.editor.setModelMarkers(model, MARKERS, []);
  });
  editor.addAction({
    id: "synapse.format",
    label: "Format Document",
    keybindings: [api.KeyMod.Shift | api.KeyMod.Alt | api.KeyCode.KeyF],
    precondition: "!editorReadonly",
    contextMenuGroupId: "1_modification",
    contextMenuOrder: 1,
    run: () => format(),
  });
  return format;
}

/** The indent width the buffer is written in, when it is one people use; four otherwise. */
function writtenIndent(model: monaco.editor.ITextModel): number {
  model.detectIndentation(true, 4);
  const width = model.getOptions().indentSize;
  return width === 2 || width === 8 ? width : 4;
}
