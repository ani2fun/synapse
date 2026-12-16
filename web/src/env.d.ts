/// <reference path="../.astro/types.d.ts" />
/// <reference types="astro/client" />

// The custom env vars this app reads (astro's IntelliSense convention:
// https://docs.astro.build/en/guides/environment-variables/#intellisense). Every one is optional —
// each reader falls back to a default and never throws on an unset var.
interface ImportMetaEnv {
  /** The axum origin for SSR fetches (client.ts's `apiBase`). Unset → http://localhost:8280. */
  readonly SYNAPSE_API_URL?: string;
  /** The public origin for canonical/OG URLs (layouts/Base.astro). Unset → the prod origin. */
  readonly SYNAPSE_SITE_URL?: string;
  /** The header quote's RSS feed (lib/quote.ts). Unset → BrainyQuote; `off` pins the bundled pool. */
  readonly SYNAPSE_QUOTE_FEED_URL?: string;
  /** The timezone whose 06:00/18:00 the header quote turns over on. Unset → Europe/Berlin. */
  readonly SYNAPSE_QUOTE_TZ?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

// Monaco's deep ESM entry ships no .d.ts of its own, but at runtime it is `export * from
// './editor.api.js'` plus the editor contributions, so it has exactly the package's public API.
// Borrowing those types lets `monaco.Environment` and `monaco.editor.*` resolve as types too:
// a shorthand `declare module "…";` makes the values `any` but leaves the namespaces empty.
declare module "monaco-editor/esm/vs/editor/edcore.main" {
  export * from "monaco-editor";
}

// The stock grammars, imported one by one so the editor can refine each before registering it.
declare module "monaco-editor/esm/vs/basic-languages/*" {
  export const language: import("monaco-editor").languages.IMonarchLanguage;
}
