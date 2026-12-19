import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import middleware from "../../middleware";

const realIndexHtml = fs.readFileSync(
  path.resolve(__dirname, "../../index.html"),
  "utf-8"
);

function isNextPassthrough(res: Response): boolean {
  return res.headers.get("x-middleware-next") === "1";
}

describe("Vercel Edge middleware", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("lets static files and API routes pass through via next()", async () => {
    const passthroughPaths = [
      "/ads.txt",
      "/robots.txt",
      "/sitemap.xml",
      "/news-sitemap.xml",
      "/favicon.png",
      "/og-default.png",
      "/placeholder.svg",
      "/index.html",
      "/assets/index-abc123.js",
      "/api/news/health",
      "/.well-known/security.txt",
    ];

    for (const p of passthroughPaths) {
      const res = await middleware(new Request(`https://vionews.in${p}`));
      expect(isNextPassthrough(res), `Expected passthrough for ${p}`).toBe(true);
    }
  });

  it("pre-renders latest headlines on homepage while keeping AdSense script", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/index.html")) {
        return new Response(realIndexHtml, { status: 200 });
      }
      if (url.includes("/rest/v1/articles")) {
        return new Response(
          JSON.stringify([
            {
              slug: "global-summit-highlights",
              title: "Global Summit Sets Clean Energy Targets",
              excerpt: "International leaders agreed on new clean energy milestones.",
              published_at: "2026-12-19T08:00:00Z",
              category_slug: "world",
              source_name: "VioNews",
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("Not found", { status: 404 });
    });

    const res = await middleware(new Request("https://vionews.in/"));
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("Global Summit Sets Clean Energy Targets");
    expect(html).toContain("/world/global-summit-highlights");
    expect(html).toContain("adsbygoogle.js");
  });

  it("replaces static shell inside #root for Vite production HTML where </body> follows #root", async () => {
    const builtHtml = realIndexHtml.replace(
      /\s*<script type="module" src="\/src\/main\.tsx"><\/script>/,
      ""
    );
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/index.html")) {
        return new Response(builtHtml, { status: 200 });
      }
      if (url.includes("/rest/v1/articles")) {
        return new Response(
          JSON.stringify([
            {
              slug: "prod-built-story",
              title: "Production Shell Replacement Test",
              excerpt: "Verifies Vite-built index.html replacement.",
              published_at: "2026-12-19T08:00:00Z",
              category_slug: "world",
              source_name: "VioNews",
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("Not found", { status: 404 });
    });

    const res = await middleware(new Request("https://vionews.in/"));
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("<article>");
    expect(html).toContain("Production Shell Replacement Test");
    expect(html).not.toContain("Our editorial team monitors global news sources");
  });

  it("strips AdSense and sets noindex on /search and /admin routes", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      return new Response(realIndexHtml, { status: 200 });
    });

    for (const p of ["/search", "/admin", "/admin/login"]) {
      const res = await middleware(new Request(`https://vionews.in${p}`));
      expect(res.status).toBe(200);
      expect(res.headers.get("X-Robots-Tag")).toContain("noindex");
      const html = await res.text();
      expect(html).not.toContain("adsbygoogle.js");
    }
  });

  it("serves /llms.txt with Vary: Accept and markdown negotiation", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async () => new Response("# VioNews\n", { status: 200 })
    );

    const plainRes = await middleware(new Request("https://vionews.in/llms.txt"));
    expect(plainRes.status).toBe(200);
    expect(plainRes.headers.get("Content-Type")).toContain("text/plain");
    expect(plainRes.headers.get("Vary")).toContain("Accept");

    const mdRes = await middleware(
      new Request("https://vionews.in/llms.txt", {
        headers: { Accept: "text/markdown" },
      })
    );
    expect(mdRes.status).toBe(200);
    expect(mdRes.headers.get("Content-Type")).toContain("text/markdown");
    expect(mdRes.headers.get("Vary")).toContain("Accept");
  });

  it("serves trust anchor pages inside the full styled React shell", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      return new Response(realIndexHtml, { status: 200 });
    });

    for (const p of ["/about", "/about/", "/contact", "/privacy-policy"]) {
      const res = await middleware(new Request(`https://vionews.in${p}`));
      expect(res.status).toBe(200);
      const body = await res.text();
      expect(body.length).toBeGreaterThan(500);
      expect(body).toContain("<h1>");
      expect(body).toContain("/src/main.tsx");
    }
  });

  it("returns HTTP 404 for unknown extensionless paths in HTML and Markdown without AdSense", async () => {
    for (const p of [
      "/some-path-that-does-not-exist",
      "/nested/unknown/path",
      "/world/too/many-segments",
    ]) {
      const htmlRes = await middleware(new Request(`https://vionews.in${p}`));
      expect(htmlRes.status).toBe(404);
      expect(htmlRes.headers.get("Content-Type")).toContain("text/html");
      expect(await htmlRes.text()).not.toContain("adsbygoogle.js");

      const mdRes = await middleware(
        new Request(`https://vionews.in${p}`, {
          headers: { Accept: "text/markdown" },
        })
      );
      expect(mdRes.status).toBe(404);
      expect(mdRes.headers.get("Content-Type")).toContain("text/markdown");
      expect(mdRes.headers.get("Vary")).toContain("Accept");
    }
  });

  it("injects article metadata, attribution, and replaces static shell inside #root", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/rest/v1/articles")) {
        return new Response(
          JSON.stringify([
            {
              id: "123",
              slug: "test-story",
              title: "Test Headline",
              seo_title: "Test Headline SEO",
              meta_description: "Test description",
              excerpt: "Test excerpt",
              content: "Paragraph one.\n\nParagraph two.",
              image_url: null,
              published_at: "2026-12-06T08:00:00Z",
              category_slug: "world",
              keywords: ["world"],
              allow_indexing: true,
              source_name: "Reuters",
              source_url: "https://example.com/story",
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.endsWith("/index.html")) {
        return new Response(realIndexHtml, { status: 200 });
      }
      return new Response("Not found", { status: 404 });
    });

    const res = await middleware(new Request("https://vionews.in/world/test-story"));
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("<title>Test Headline SEO | VioNews</title>");
    expect(html).toContain("window.__INITIAL_ARTICLE__=");
    expect(html).toContain("https://vionews.in/og-default.png");
    expect(html).toContain("https://vionews.in/favicon.png");
    expect(html).not.toContain("og-default.jpg");
    expect(html).not.toContain("logo.png");
    expect(html).toContain("Paragraph one.");
    expect(html).toContain("coverage from Reuters");
    expect(html).toContain("adsbygoogle.js");
    expect(html).not.toContain('class="vn-static-shell"');
  });

  it("strips AdSense script on allow_indexing=false articles", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/rest/v1/articles")) {
        return new Response(
          JSON.stringify([
            {
              id: "456",
              slug: "thin-story",
              title: "Thin Headline",
              seo_title: null,
              meta_description: null,
              excerpt: "Short excerpt",
              content: "Short body.",
              image_url: null,
              published_at: "2026-12-06T08:00:00Z",
              category_slug: "world",
              keywords: ["world"],
              allow_indexing: false,
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.endsWith("/index.html")) {
        return new Response(realIndexHtml, { status: 200 });
      }
      return new Response("Not found", { status: 404 });
    });

    const res = await middleware(new Request("https://vionews.in/world/thin-story"));
    expect(res.status).toBe(200);
    expect(res.headers.get("X-Robots-Tag")).toContain("noindex");
    const html = await res.text();
    expect(html).not.toContain("adsbygoogle.js");
  });

  it("returns HTTP 410 for missing articles in valid categories without AdSense", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify([]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    );

    const res = await middleware(new Request("https://vionews.in/world/deleted-story"));
    expect(res.status).toBe(410);
    expect(await res.text()).not.toContain("adsbygoogle.js");
  });
});
