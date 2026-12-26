// ──────────────────────────────────────────────────────────────────
// JAVA TRACER WRAP
// ──────────────────────────────────────────────────────────────────
// The JVM counterpart of python.ts. Embeds the user's Java source (base64,
// UTF-8-safe) into the harness (java-harness.java, imported ?raw) — a
// self-contained `public class Main` (first line `// __SYNAPSE_TRACER__`) that
// go-judge compiles with `javac` and runs; at runtime it compiles the embedded
// source unchanged, weaves its hooks into the BYTECODE, and prints the heap trace
// between the __SYNAPSE_HEAP_* markers. Lazy @tracer island, so the harness
// string is off the initial bundle.

import harness from "./java-harness.java?raw";

const PLACEHOLDER = "__SYNAPSE_USER_SOURCE_B64__";

// btoa only handles Latin-1; encode UTF-8 bytes first so non-ASCII source survives (same as python.ts).
function utf8ToBase64(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

/**
 * The harness without its comment lines and indentation. `/api/run` refuses a program over 64 KiB
 * and those are a third of this one, so sending them left a reader's own Java about 4 KB. Its first
 * line stays: the server knows a traced program by it.
 *
 * By LINE, which is enough for a file this repo writes: a comment is dropped when it opens its
 * line, and one that follows code is kept with it.
 */
function slim(source: string): string {
  const [sentinel, ...lines] = source.split("\n");
  let inBlock = false;
  const code = lines.flatMap((line) => {
    const text = line.trim();
    const opens = !inBlock && text.startsWith("/*");
    if (inBlock || opens) {
      inBlock = !text.includes("*/");
      return [];
    }
    return text === "" || text.startsWith("//") ? [] : [text];
  });
  return [sentinel, ...code, ""].join("\n");
}

const SLIM = slim(harness);

/** The traced program to send to /api/run: the harness with the user Java source embedded. */
export function wrapJava(source: string): string {
  // The header comment names the placeholder too, and `slim` has dropped it: embedded there as
  // well, the program would be sent twice. `replaceAll` so a second mention in code can never leave
  // a literal placeholder for the harness to decode. Pinned by tracer.test.ts.
  return SLIM.replaceAll(PLACEHOLDER, utf8ToBase64(source));
}
