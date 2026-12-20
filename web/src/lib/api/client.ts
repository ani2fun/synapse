// The typed API client — fetches decoding the wire DTOs the server publishes as OpenAPI,
// generated into `./schema.gen.ts` (never hand-typed). Errors surface as an `ApiFailure`; its
// `.message` follows one decode format (`error: detail`, `error` alone with no detail, `HTTP n`
// when the body was not the envelope at all), so error copy shown to a reader stays consistent
// across every endpoint.

import * as log from "../log";
import type { components } from "./schema.gen";

// ── wire type aliases ───────────────────────────────────────────────────────────────────────
// The `Dto` suffix is the wire struct's Rust name, not vocabulary the rest of `web/` should
// have to spell — these are what every other module imports.

export type ApiErrorBody = components["schemas"]["ApiError"];
export type SynapseIndex = components["schemas"]["SynapseIndexDto"];
export type CatalogEntry = components["schemas"]["CatalogEntryDto"];
export type LessonPayload = components["schemas"]["LessonPayloadDto"];
export type RunRequest = components["schemas"]["RunRequest"];
export type RunResult = components["schemas"]["RunResult"];
export type FormatRequest = components["schemas"]["FormatRequest"];
export type FormatResult = components["schemas"]["FormatResult"];
export type SubmitRequest = components["schemas"]["SubmitRequestDto"];
export type SubmissionAccepted = components["schemas"]["SubmissionAcceptedDto"];
export type SubmitAccess = components["schemas"]["SubmitAccessDto"];
export type Submission = components["schemas"]["SubmissionDto"];
export type DeleteResult = components["schemas"]["DeleteResultDto"];
export type ProgressList = components["schemas"]["ProgressListDto"];
export type CanvasBodyWire = components["schemas"]["CanvasBodyDto"];
export type CanvasIdeaWire = components["schemas"]["CanvasIdeaDto"];
export type CanvasEntry = components["schemas"]["CanvasEntryDto"];
export type SaveCanvasRequest = components["schemas"]["SaveCanvasRequestDto"];
export type Note = components["schemas"]["NoteDto"];
export type SaveNoteRequest = components["schemas"]["SaveNoteRequestDto"];
export type Me = components["schemas"]["MeDto"];
export type AuthConfig = components["schemas"]["AuthConfigDto"];
export type SearchResults = components["schemas"]["SearchResultsDto"];
export type SearchHit = components["schemas"]["SearchHitDto"];
export type SnippetSegment = components["schemas"]["SnippetSegmentDto"];
export type BlogSummary = components["schemas"]["BlogSummaryDto"];
export type BlogPost = components["schemas"]["BlogPostDto"];
export type AllowlistEntry = components["schemas"]["AllowlistEntryDto"];
export type GrantRequest = components["schemas"]["GrantRequestDto"];
export type ContentSource = components["schemas"]["ContentSourceDto"];
export type RegisterContentSource = components["schemas"]["RegisterContentSourceDto"];
export type ContentReader = components["schemas"]["ContentReaderDto"];
export type CatalogWarning = components["schemas"]["CatalogWarningDto"];
export type EditConfig = components["schemas"]["EditConfigDto"];
export type EditSource = components["schemas"]["EditSourceDto"];
export type ProposeEditRequest = components["schemas"]["ProposeEditRequestDto"];
export type EditRequest = components["schemas"]["EditRequestDto"];
export type TutorConfig = components["schemas"]["TutorConfigDto"];
export type ChatMessage = components["schemas"]["ChatMessage"];
export type TutorChatRequest = components["schemas"]["TutorChatRequestDto"];
export type TutorChatResponse = components["schemas"]["TutorChatResponseDto"];
export type ListenConfig = components["schemas"]["ListenConfigDto"];
export type ListenVoice = components["schemas"]["ListenVoiceDto"];
export type ListenRequest = components["schemas"]["ListenRequestDto"];
export type ListenTicket = components["schemas"]["ListenTicketDto"];
export type ListenMarks = components["schemas"]["ListenMarksDto"];

/**
 * `DELETE /api/me`'s 200 body has no OpenAPI schema — `identity::http::delete_me` answers
 * `Json(serde_json::json!({ "deleted": true }))` ad hoc (see server/src/identity/http/mod.rs).
 * There is nothing to generate this from, so it is spelled by hand, once, here.
 */
export interface DeleteMeResult {
  deleted: boolean;
}

// ── the origin seam ─────────────────────────────────────────────────────────────────────────

/**
 * In the browser every fetch is same-origin, so the base is `""` — plain relative paths. SSR
 * has no browser origin to be relative to: that fetch is a real network hop to the axum
 * process, and `SYNAPSE_API_URL` names where. `import.meta.env` first (Astro/Vite's own env
 * loading, what every other server-side module in `web/` reads); `process.env` as a plain-Node
 * fallback for code paths that run outside Vite's pipeline.
 */

/** One line per wire call — a single chokepoint for the request flow trace. */
async function loggedFetch(input: string, init?: RequestInit): Promise<Response> {
  log.debug(`${init?.method ?? "GET"} ${input}`);
  return fetch(input, init);
}

export function apiBase(): string {
  if (typeof window !== "undefined") return "";
  return import.meta.env.SYNAPSE_API_URL ?? process.env.SYNAPSE_API_URL ?? "http://localhost:8280";
}

// ── the bearer seam ──────────────────────────────────────────────────────────────────────────

let tokenProvider: () => string | null = () => null;

/**
 * Identity installs this once, at startup; every call below reads it through `bearerHeaders`.
 * The default stays anonymous — this module never imports identity, keeping `api` feature-
 * agnostic.
 */
export function installTokenProvider(provider: () => string | null): void {
  tokenProvider = provider;
}

/** Every call's headers run through this — an absent token means an anonymous request, not an
 *  error; the server decides what anonymous is allowed to do. */
export function bearerHeaders(): Record<string, string> {
  const token = tokenProvider();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

// ── the error shape ─────────────────────────────────────────────────────────────────────────

/**
 * Thrown by every call below on a non-2xx response. `status` and `envelope` are there for
 * callers that want to branch (a 404 reads differently from a 503); `.message` is already the
 * human string a reader can be shown, formatted exactly like the Rust client's `decode`:
 * `error: detail` when the server sent a detail, `error` alone otherwise, `HTTP n` when the body
 * was not the envelope shape at all (a proxy 502, a body an intermediary stripped).
 */
export class ApiFailure extends Error {
  readonly status: number;
  readonly envelope: ApiErrorBody | null;

  constructor(status: number, envelope: ApiErrorBody | null) {
    super(ApiFailure.format(status, envelope));
    this.name = "ApiFailure";
    this.status = status;
    this.envelope = envelope;
  }

  private static format(status: number, envelope: ApiErrorBody | null): string {
    if (!envelope) return `HTTP ${status}`;
    return envelope.detail ? `${envelope.error}: ${envelope.detail}` : envelope.error;
  }
}

// ── the transport chokepoint ────────────────────────────────────────────────────────────────

async function errorBody(response: Response): Promise<ApiErrorBody | null> {
  try {
    return (await response.json()) as ApiErrorBody;
  } catch {
    return null;
  }
}

/**
 * The one place a `Response` becomes either a decoded value or a thrown `ApiFailure` — every
 * call below funnels through it, so the error-message format lives in exactly one place. A 204
 * (only `allowlistRevoke` today) has no body to parse; callers instantiate `T = void` there, and
 * `undefined` is a legal `void`, so this stays the single decode path rather than the Rust
 * client's bespoke `allowlist_revoke` (hand-rolled there because Rust has no `void` to unify
 * around — TypeScript's does the job instead).
 */
async function decode<T>(response: Response): Promise<T> {
  if (!response.ok) {
    throw new ApiFailure(response.status, await errorBody(response));
  }
  // Ask what ARRIVED rather than listing the statuses that answer without a body. More than one
  // does: 204 for a revoke or a reset, and 202 for "sync now", whose work belongs to the reconcile
  // loop and not to this reply. `response.json()` on an empty body throws "Unexpected end of JSON
  // input" — which surfaced as a red banner on the admin panel every time a sync was queued
  // SUCCESSFULLY, and is the kind of error that teaches you to distrust a button that works.
  const body = await response.text();
  return (body === "" ? undefined : JSON.parse(body)) as T;
}

async function get<T>(path: string, bearer?: string): Promise<T> {
  const headers = bearer ? { Authorization: `Bearer ${bearer}` } : bearerHeaders();
  const response = await loggedFetch(`${apiBase()}${path}`, { headers });
  return decode<T>(response);
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const response = await loggedFetch(`${apiBase()}${path}`, {
    method: "POST",
    headers: { ...bearerHeaders(), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return decode<T>(response);
}

async function put<T>(path: string, body: unknown): Promise<T> {
  const response = await loggedFetch(`${apiBase()}${path}`, {
    method: "PUT",
    headers: { ...bearerHeaders(), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return decode<T>(response);
}

async function del<T>(path: string): Promise<T> {
  const response = await loggedFetch(`${apiBase()}${path}`, { method: "DELETE", headers: bearerHeaders() });
  return decode<T>(response);
}

// ── the endpoints, one function per server route ───────────────────────────────────────────────

/** The browsable library index. `bearer` is for a caller asking before the session has settled. */
export function fetchIndex(bearer?: string): Promise<SynapseIndex> {
  return get<SynapseIndex>("/api/synapse/index", bearer);
}

/**
 * Full-text search across the merged library — ranked hits, best first, each with a quote from
 * the prose it matched.
 *
 * The reply echoes the query back. That is not decoration: the palette fires one of these per
 * debounced keystroke, replies can land out of order, and comparing the echo against what is
 * currently typed is what lets a late answer to an abandoned query be dropped rather than
 * painted over the current one.
 */
export function searchCatalog(query: string, book?: string): Promise<SearchResults> {
  const scope = book ? `&book=${encodeURIComponent(book)}` : "";
  return get<SearchResults>(`/api/synapse/search?q=${encodeURIComponent(query)}${scope}`);
}

/** A lesson by its full directory-mirror path. `bearer` as in `fetchIndex`. */
export function lesson(path: string[], bearer?: string): Promise<LessonPayload> {
  return get<LessonPayload>(`/api/synapse/${path.join("/")}`, bearer);
}

/**
 * Run one snippet in the sandbox — a badly-running program is still a resolved `RunResult`.
 * Needs a signed-in caller: anonymous is a 401.
 */
export function run(request: RunRequest): Promise<RunResult> {
  return post<RunResult>("/api/run", request);
}

/**
 * Format one source file in the sandbox — Rust and Scala only; every other language is formatted in
 * the browser (`lib/islands/editor/format`). Source that does not parse resolves as `rejected`.
 */
export function formatCode(request: FormatRequest): Promise<FormatResult> {
  return post<FormatResult>("/api/format", request);
}

/** Submit a solution — the 202 hands back the id the poll loop watches. */
export function submit(request: SubmitRequest): Promise<SubmissionAccepted> {
  return post<SubmissionAccepted>("/api/submissions", request);
}

/** Whether the caller passes the submit gate — the code labs open for exactly these accounts. */
export function submitAccess(): Promise<SubmitAccess> {
  return get<SubmitAccess>("/api/submissions/access");
}

/** The caller's OWN submissions for a lesson, newest first (anonymous → `[]`). */
export function submissionsFor(path: string[]): Promise<Submission[]> {
  return get<Submission[]>(`/api/submissions?path=${path.join("/")}`);
}

/** One poll tick. */
export function submission(id: string): Promise<Submission> {
  return get<Submission>(`/api/submissions/${id}`);
}

/** The blog listing, newest first. */
export function blogList(): Promise<BlogSummary[]> {
  return get<BlogSummary[]>("/api/blog");
}

/** One post with body + neighbours. */
export function blogPost(slug: string): Promise<BlogPost> {
  return get<BlogPost>(`/api/blog/${slug}`);
}

/** The SPA's Keycloak coordinates. */
export function authConfig(): Promise<AuthConfig> {
  return get<AuthConfig>("/api/auth/config");
}

/** Who the server says holds this token. Named, not read from the bearer seam: the answer is what
 *  decides whether the seam may carry it. */
export function me(bearer: string): Promise<Me> {
  return get<Me>("/api/me", bearer);
}

/** Erase every submission of the caller ("reset my data"). */
export function eraseSubmissions(): Promise<DeleteResult> {
  return del<DeleteResult>("/api/submissions");
}

/** The caller's completed lesson paths (anonymous → `[]`) — the reader merges these into its
 *  local ✓ set so progress follows the account across devices. */
export async function listProgress(): Promise<string[]> {
  return (await get<ProgressList>("/api/progress")).completed;
}

/** Mark one lesson complete for the caller; returns the caller's full completed list after the
 *  mark (an authoritative snapshot the reader can ignore or self-heal from). */
export async function markProgress(path: string): Promise<string[]> {
  return (await post<ProgressList>("/api/progress", { path })).completed;
}

/** Un-mark ONE lesson; returns the caller's remaining completed list, mirroring `markProgress`.
 *
 *  Segments are encoded individually so the `/` separators survive — the route is a catch-all
 *  over a `/`-joined lesson path, and `encodeURIComponent` on the whole string would turn the
 *  path into one escaped segment that matches nothing. */
export async function unmarkProgress(path: string): Promise<string[]> {
  const encoded = path.split("/").map(encodeURIComponent).join("/");
  return (await del<ProgressList>(`/api/progress/${encoded}`)).completed;
}

// ── the design canvas ───────────────────────────────────────────────────────────────────────
// The reader's PLAN for a problem, saved the way their code is. The list ships full bodies, so
// opening a saved entry costs no second request.

/** The caller's OWN canvas entries for one problem, newest first (anonymous → `[]`). */
export function canvasEntriesFor(path: string[]): Promise<CanvasEntry[]> {
  return get<CanvasEntry[]>(`/api/canvas?path=${path.join("/")}`);
}

/** Save one entry — the 201 carries the stored row, whose id and timestamp the store minted. */
export function saveCanvasEntry(request: SaveCanvasRequest): Promise<CanvasEntry> {
  return post<CanvasEntry>("/api/canvas", request);
}

/** Owner-only delete; a 403 means the id exists but is someone else's. */
export function deleteCanvasEntry(id: string): Promise<DeleteResult> {
  return del<DeleteResult>(`/api/canvas/${id}`);
}

/** Erase every canvas entry of the caller — the account page's "erase my data" leg. */
export function eraseCanvasEntries(): Promise<DeleteResult> {
  return del<DeleteResult>("/api/canvas");
}

// ── problem notes ───────────────────────────────────────────────────────────────────────────

/** The caller's note for one problem — empty text and no `updatedAt` when there is none, or when
 *  the caller is anonymous. */
export function noteFor(path: string[]): Promise<Note> {
  return get<Note>(`/api/notes?path=${path.join("/")}`);
}

/** Replace the caller's note for one problem (bearer required). Empty text deletes it. */
export function saveNote(request: SaveNoteRequest): Promise<Note> {
  return put<Note>("/api/notes", request);
}

/** Erase every note of the caller — the account page's "erase my data" leg. */
export function eraseNotes(): Promise<DeleteResult> {
  return del<DeleteResult>("/api/notes");
}

/** Reset the caller's progress — clears every ✓ tick server-side; submissions are untouched. */
export function resetProgress(): Promise<DeleteResult> {
  return del<DeleteResult>("/api/progress");
}

/** Remove the caller's sign-in (the Keycloak account). App data is the separate verb above —
 *  the account page orchestrates erase → delete. */
export function deleteMe(): Promise<DeleteMeResult> {
  return del<DeleteMeResult>("/api/me");
}

/** The coach's coordinates — always answers; `enabled: false` is the off state. */
export function tutorConfig(): Promise<TutorConfig> {
  return get<TutorConfig>("/api/tutor/config");
}

/** One coaching turn — the full transcript up, one reply back (a 404 means the coach is off). */
export function tutorChat(request: TutorChatRequest): Promise<TutorChatResponse> {
  return post<TutorChatResponse>("/api/tutor/chat", request);
}

/** The admin allowlist (the server re-checks admin per call — these 401/403 for everyone else). */
export function allowlist(): Promise<AllowlistEntry[]> {
  return get<AllowlistEntry[]>("/api/admin/allowlist");
}

/** Grant (upsert) — the stored row comes back. */
export function allowlistGrant(request: GrantRequest): Promise<AllowlistEntry> {
  return post<AllowlistEntry>("/api/admin/allowlist", request);
}

/** `undefined` on 204; a 404 surfaces as an `ApiFailure`. */
export function allowlistRevoke(username: string): Promise<void> {
  return del<void>(`/api/admin/allowlist/${username}`);
}

// ── content repositories ────────────────────────────────────────────────────────────────────
// Which repositories feed the library. The primary checkout is deliberately absent: it arrives by
// git-sync, is always mounted and is always first, which is what makes a book safe to migrate.

/** Every registered repository, in mount order, with its sync state. */
export function contentSources(): Promise<ContentSource[]> {
  return get<ContentSource[]>("/api/admin/content-sources");
}

/** Register or re-register. Keyed on the id derived from `repo`, so posting twice edits the row. */
export function contentSourceRegister(request: RegisterContentSource): Promise<ContentSource> {
  return post<ContentSource>("/api/admin/content-sources", request);
}

/** Unregister. The checkout is reclaimed on the next reconcile, after the mount is recomputed. */
export function contentSourceRemove(id: string): Promise<void> {
  return del<void>(`/api/admin/content-sources/${id}`);
}

/** Ask the reconcile loop to run now rather than on its next tick. 503 when it is not running. */
export function contentSourcesSync(): Promise<void> {
  return post<void>("/api/admin/content-sources/sync", {});
}

/** What the merge resolved across sources — which copy of a duplicated book is actually serving. */
export function contentWarnings(): Promise<CatalogWarning[]> {
  return get<CatalogWarning[]>("/api/admin/content-warnings");
}

// A private source's reader list. Names are canonicalised server-side (trimmed, lowercased) so a
// grant is stored under the spelling the reader's token will carry; a grant or revoke wakes the
// reconcile loop, so it takes effect within seconds rather than on the next tick.

/** The reader list, newest grant first. 404 when the source is not registered. */
export function contentReaders(id: string): Promise<ContentReader[]> {
  return get<ContentReader[]>(`/api/admin/content-sources/${id}/readers`);
}

/** Grant (upsert) — the stored row comes back. */
export function contentReaderGrant(id: string, request: GrantRequest): Promise<ContentReader> {
  return post<ContentReader>(`/api/admin/content-sources/${id}/readers`, request);
}

/** `undefined` on 204; a 404 surfaces as an `ApiFailure`. */
export function contentReaderRevoke(id: string, username: string): Promise<void> {
  return del<void>(`/api/admin/content-sources/${id}/readers/${encodeURIComponent(username)}`);
}

// ── content editing ─────────────────────────────────────────────────────────────────────────
// A deployment with `CONTENT_FORGE=off` never mounts these, so every call below can 404 as a
// whole-feature answer rather than a per-resource one. Callers treat that as "editing is off".

/** Whether this deployment offers editing and whether THIS caller may use it (anonymous is a
 *  legitimate answer, not a 401 — the lesson page asks before it knows who is reading). */
export function editConfig(): Promise<EditConfig> {
  return get<EditConfig>("/api/edits/config");
}

/** A lesson's file, whole — frontmatter fence included, because that is what gets committed. */
export function editSource(path: string): Promise<EditSource> {
  return get<EditSource>(`/api/edits/source/${path}`);
}

/** Propose the edit — a 409 means the page moved under the editor and the draft must be reapplied. */
export function proposeEdit(request: ProposeEditRequest): Promise<EditRequest> {
  return post<EditRequest>("/api/edits", request);
}

/** The caller's own change requests, newest first. */
export function myEdits(): Promise<EditRequest[]> {
  return get<EditRequest[]>("/api/edits");
}

/** The content-editor allowlist — a SEPARATE grant from the submit allowlist above. */
export function contentEditors(): Promise<AllowlistEntry[]> {
  return get<AllowlistEntry[]>("/api/admin/content-editors");
}

export function contentEditorGrant(request: GrantRequest): Promise<AllowlistEntry> {
  return post<AllowlistEntry>("/api/admin/content-editors", request);
}

export function contentEditorRevoke(username: string): Promise<void> {
  return del<void>(`/api/admin/content-editors/${username}`);
}

/** Whether this caller may have lessons read aloud — 404 when the deployment has no speech engine. */
export function listenConfig(): Promise<ListenConfig> {
  return get<ListenConfig>("/api/listen/config");
}

/** Spend the bearer on a ticket: the returned `url` is what the `<audio>` element plays. */
export function startListen(request: ListenRequest): Promise<ListenTicket> {
  return post<ListenTicket>("/api/listen", request);
}

/** How long each synthesised unit of a listen plays, from unit `from` — `marksPath` is the
 *  ticket's URL with `/marks` in place of `.mp3`. No bearer needed: the ticket is the grant. */
export function listenMarks(marksPath: string, from: number): Promise<ListenMarks> {
  return get<ListenMarks>(`${marksPath}?from=${from}`);
}

/** The listen allowlist — a THIRD grant, separate from submitting and editing. */
export function listeners(): Promise<AllowlistEntry[]> {
  return get<AllowlistEntry[]>("/api/admin/listeners");
}

export function listenerGrant(request: GrantRequest): Promise<AllowlistEntry> {
  return post<AllowlistEntry>("/api/admin/listeners", request);
}

export function listenerRevoke(username: string): Promise<void> {
  return del<void>(`/api/admin/listeners/${username}`);
}
