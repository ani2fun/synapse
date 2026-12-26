/**
 * "Visualise" on a listing: opens the code on screen in `/viz`, already tracing. Two callers — a
 * lesson's language tabs (`fenceGroups.ts`) and the solution viewer.
 *
 * It renders NOTHING until the reader is known to be admitted to the labs and the link is built,
 * and nothing at all for code the tracer cannot follow: C++, or Java without a `main`. An
 * affordance that could only end in a refusal is worse than none.
 *
 * A new tab, so the lesson stays where it was and the two can be read side by side.
 */
import { useEffect, useState } from "preact/hooks";

import * as log from "../../lib/log";
import { traceOnArrival, vizHref } from "../vizlab/link";
import type { Program } from "../vizlab/link";
import { whenLabsOpen } from "./labAccess";

export interface VizLinkProps {
  /** The caller's own button class. */
  class: string;
  /** Every language of the listing, as WHOLE programs — a solution's hidden driver included. */
  programs: readonly Program[];
  active: number;
  /** What the program reads, when the page knows of a sample. */
  stdin: string;
}

export function VizLink({ class: className, programs, active, stdin }: VizLinkProps) {
  const [admitted, setAdmitted] = useState(false);
  const [href, setHref] = useState<string | null>(null);

  useEffect(() => whenLabsOpen(() => setAdmitted(true)), []);
  useEffect(() => {
    // The last tab's link goes first, so it can never be followed from this one.
    setHref(null);
    if (!admitted) return;
    let current = true;
    void vizHref(programs, active, stdin).then((next) => {
      if (current) setHref(next);
    });
    return () => {
      current = false;
    };
  }, [admitted, active]);

  if (href == null) return null;
  return (
    <a
      class={className}
      href={href}
      target="_blank"
      title="Watch this code run, step by step, in the visualisation lab"
      onClick={() => {
        log.info(`visualise: opening ${programs[active]!.language} in the lab`);
        traceOnArrival(href.slice(href.indexOf("#")));
      }}
    >
      <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
        <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"></path>
        <circle cx="12" cy="12" r="3"></circle>
      </svg>
      <span>Visualise</span>
    </a>
  );
}
