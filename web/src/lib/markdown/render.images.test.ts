// Lesson-local images (ADR-RS013): a relative `_assets/…` image src names a file beside the lesson,
// so the renderer rewrites it to the route that serves that file for the page being rendered.
import { describe, expect, it } from "vitest";

import { localImageUrl, renderLesson } from "./render";

const PAGE = "learn/building-synapse/the-system-in-c4/context";

describe("lesson-local images", () => {
  it("rewrites an _assets image to its /content-assets URL", async () => {
    const html = await renderLesson("![Keycloak login](_assets/keycloak-login.png)", { slugPath: PAGE });
    expect(html).toContain(`src="/content-assets/${PAGE}/_assets/keycloak-login.png"`);
    expect(html).toContain('alt="Keycloak login"');
  });

  it("rewrites images nested in lists and links, and a ./ prefix", async () => {
    const html = await renderLesson("- [![a](./_assets/screens/a.svg)](https://example.com)", { slugPath: PAGE });
    expect(html).toContain(`src="/content-assets/${PAGE}/_assets/screens/a.svg"`);
  });

  it("rewrites every frame of a stepping figure", async () => {
    const md = ["![Flow — frame 1 of 2](_assets/f1.png)", "", "![Flow — frame 2 of 2](_assets/f2.png)"].join("\n");
    const html = await renderLesson(md, { slugPath: PAGE });
    const frames = JSON.parse(decodeURIComponent(/data-frames="([^"]*)"/.exec(html)![1]));
    expect(frames).toEqual([`/content-assets/${PAGE}/_assets/f1.png`, `/content-assets/${PAGE}/_assets/f2.png`]);
  });

  it("leaves other srcs, traversal, and pages without a slug path alone", () => {
    expect(localImageUrl("/media/java/x.png", PAGE)).toBe("/media/java/x.png");
    expect(localImageUrl("https://example.com/_assets/x.png", PAGE)).toBe("https://example.com/_assets/x.png");
    expect(localImageUrl("_assets/../01-intro.md", PAGE)).toBe("_assets/../01-intro.md");
    expect(localImageUrl("_assets/x.png", undefined)).toBe("_assets/x.png");
  });
});

// Lesson-local recordings (ADR-RS016) are raw HTML, rewritten in the tag's own text.
describe("lesson-local recordings", () => {
  const transcript = (audio: string, timings: string) =>
    `<div class="audio-transcript" data-timings="${timings}">\n\n<audio controls src="${audio}"></audio>\n\n</div>`;

  it("point an <audio> and its timings at the files beside the lesson", async () => {
    const html = await renderLesson(transcript("_assets/d.mp3", "./_assets/d.timings.json"), { slugPath: PAGE });
    expect(html).toContain(`src="/content-assets/${PAGE}/_assets/d.mp3"`);
    expect(html).toContain(`data-timings="/content-assets/${PAGE}/_assets/d.timings.json"`);
  });

  it("leave a path that is not lesson-local, and a page with no slug path, as written", async () => {
    const media = await renderLesson(transcript("/media/b/d.mp3", "/media/b/d.json"), { slugPath: PAGE });
    expect(media).toContain('src="/media/b/d.mp3"');
    expect(await renderLesson(transcript("_assets/d.mp3", "_assets/d.timings.json"))).toContain('src="_assets/d.mp3"');
  });
});
