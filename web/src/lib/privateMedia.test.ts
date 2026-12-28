import { describe, expect, it, vi } from "vitest";

describe("privateMedia", () => {
  it("resolves every path to itself until a resolver is installed", async () => {
    vi.resetModules();
    const media = await import("./privateMedia");
    expect(media.privateMediaActive()).toBe(false);
    await expect(media.resolveMedia("/media/book/a.png")).resolves.toBe("/media/book/a.png");
  });

  it("fetches a /media path once, however often it is asked for", async () => {
    vi.resetModules();
    const media = await import("./privateMedia");
    const fetchBlob = vi.fn(async (url: string) => `blob:${url}`);
    media.installPrivateMedia(fetchBlob);

    const [first, second] = await Promise.all([
      media.resolveMedia("/media/book/frame-1.png"),
      media.resolveMedia("/media/book/frame-1.png"),
    ]);

    expect(first).toBe("blob:/media/book/frame-1.png");
    expect(second).toBe(first);
    expect(fetchBlob).toHaveBeenCalledTimes(1);
  });

  it("fetches a lesson-local /content-assets image with the bearer too", async () => {
    vi.resetModules();
    const media = await import("./privateMedia");
    const fetchBlob = vi.fn(async (url: string) => `blob:${url}`);
    media.installPrivateMedia(fetchBlob);

    const url = "/content-assets/learn/book/lesson/_assets/shot.png";
    await expect(media.resolveMedia(url)).resolves.toBe(`blob:${url}`);
    expect(fetchBlob).toHaveBeenCalledWith(url);
  });

  it("leaves non-media URLs alone even when private", async () => {
    vi.resetModules();
    const media = await import("./privateMedia");
    const fetchBlob = vi.fn(async (url: string) => `blob:${url}`);
    media.installPrivateMedia(fetchBlob);

    await expect(media.resolveMedia("https://example.com/x.png")).resolves.toBe("https://example.com/x.png");
    expect(fetchBlob).not.toHaveBeenCalled();
  });

  it("falls back to the original path when the fetch is refused, so the image shows as broken", async () => {
    vi.resetModules();
    const media = await import("./privateMedia");
    media.installPrivateMedia(async () => {
      throw new Error("403");
    });

    await expect(media.resolveMedia("/media/book/gone.png")).resolves.toBe("/media/book/gone.png");
  });
});

describe("fetchPrivateText", () => {
  it("fetches a lesson-local asset's text through the installed fetcher, not a blob URL", async () => {
    vi.resetModules();
    const media = await import("./privateMedia");
    const fetchBlob = vi.fn(async (url: string) => `blob:${url}`);
    const fetchText = vi.fn(async (url: string) => `text of ${url}`);
    media.installPrivateMedia(fetchBlob, fetchText);

    await expect(media.fetchPrivateText("/content-assets/b/l/_assets/_simulators/index.html")).resolves.toBe(
      "text of /content-assets/b/l/_assets/_simulators/index.html",
    );
    expect(fetchBlob).not.toHaveBeenCalled();
  });

  it("rejects with no fetcher installed, or for a path outside /content-assets", async () => {
    vi.resetModules();
    const media = await import("./privateMedia");
    await expect(media.fetchPrivateText("/content-assets/b/l/_assets/_simulators/a.js")).rejects.toThrow();
    media.installPrivateMedia(async (u) => u, async (u) => u);
    await expect(media.fetchPrivateText("/media/b/a.png")).rejects.toThrow();
  });
});

describe("mediaText", () => {
  it("reads a private book's data file with the bearer, and leaves other paths to a plain fetch", async () => {
    vi.resetModules();
    const media = await import("./privateMedia");
    const plain = vi.fn(async () => new Response("plain"));
    vi.stubGlobal("fetch", plain);
    await expect(media.mediaText("/media/b/dialogue-1.json")).resolves.toBe("plain");

    media.installPrivateMedia(async (u) => u, async (url) => `gated ${url}`);
    await expect(media.mediaText("/media/b/dialogue-1.json")).resolves.toBe("gated /media/b/dialogue-1.json");
    const beside = "/content-assets/b/topic/dialogue-1/_assets/dialogue-1.timings.json";
    await expect(media.mediaText(beside)).resolves.toBe(`gated ${beside}`);
    expect(plain).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it("rejects when the file is refused", async () => {
    vi.resetModules();
    const media = await import("./privateMedia");
    vi.stubGlobal("fetch", async () => new Response("", { status: 401 }));
    await expect(media.mediaText("/media/b/dialogue-1.json")).rejects.toThrow("401");
    vi.unstubAllGlobals();
  });
});
