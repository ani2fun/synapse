/**
 * "How do I give my program input?", answered beside the Input box for the language on screen:
 * a small program that reads two lines, what to type for it, and what it prints.
 */
import { useState } from "preact/hooks";

import { COPY, INFO } from "./icons";
import { EXAMPLE_INPUT, EXAMPLE_OUTPUT, inputHelpFor } from "./inputHelp";
import { Popover } from "./Popover";
import { languageInfo } from "./starters";

interface Props {
  language: string;
  onCopy: (code: string) => void;
}

export function InputHelpPopover({ language, onCopy }: Props) {
  const [open, setOpen] = useState(false);
  const { label } = languageInfo(language);
  const help = inputHelpFor(language);
  if (help == null) return null;

  return (
    <Popover open={open} onOpenChange={setOpen} label="How to read input" triggerClass="pane-hd__btn" align="end" trigger={INFO}>
      <div class="clab-help" data-codelab-input-help={language}>
        <p class="clab-set__title">Reading input in {label}</p>
        <p class="clab-help__text">
          Type the input in this box before you press Run. Your program reads it from standard input, as if it
          were typed at the keyboard. Command-line arguments are not passed.
        </p>
        <div class="clab-help__hd">
          <span class="clab-out__label">Example</span>
          <button type="button" class="pane-hd__btn" aria-label="Copy the example" title="Copy the example" onClick={() => onCopy(help.code)}>
            {COPY}
          </button>
        </div>
        <pre class="clab-help__code" tabIndex={0}>{help.code.trimEnd()}</pre>
        {help.tip != null && <p class="clab-help__text">{help.tip}</p>}
        <div class="clab-help__io">
          <div>
            <p class="clab-out__label">Input</p>
            <pre class="clab-help__code">{EXAMPLE_INPUT}</pre>
          </div>
          <div>
            <p class="clab-out__label">Output</p>
            <pre class="clab-help__code">{EXAMPLE_OUTPUT.trimEnd()}</pre>
          </div>
        </div>
      </div>
    </Popover>
  );
}
