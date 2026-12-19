import { next } from "@vercel/edge";

export const config = {
  // Intercept routes to:
  // 1. Serve /llms.txt with Accept: text/markdown negotiation & Vary: Accept
  // 2. Pre-render homepage (/), category pages, and trust pages with real HTML inside #root
  // 3. Strip AdSense scripts on utility/admin/search/noindex pages
  // 4. Return real HTTP 404 for unknown extensionless SPA paths
  // 5. Inject SEO metadata, body HTML, or 410 Gone for the five news categories
  // Static files (/ads.txt, /robots.txt, /sitemap.xml, /favicon.png, /assets/*)
  // and /api/* pass straight through via next() inside the handler.
  matcher: ["/:path*"],
};

const SUPABASE_URL = "https://astgtlzsojrtxmubezpt.supabase.co";
const SUPABASE_ANON_KEY =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImFzdGd0bHpzb2pydHhtdWJlenB0Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzAwNTM0NjksImV4cCI6MjA4NTYyOTQ2OX0.nLSRkAepvmnmfKuZZ_8CUF7yc5R9-ymmMhG3KEMXVZo";

const CATEGORIES = new Set(["world", "technology", "business", "politics", "sports"]);
const SITE_URL = "https://vionews.in";

// All valid top-level paths served by the SPA router — used to distinguish
// real routes from unknown paths that should return HTTP 404.
const KNOWN_PATHS = new Set([
  "", "world", "technology", "business", "politics", "sports",
  "about", "contact", "privacy-policy", "terms-of-service",
  "disclaimer", "team", "authors", "faq", "search",
  "admin", "article", "category",
]);

const CATEGORY_DISPLAY: Record<string, string> = {
  world: "World",
  technology: "Technology",
  business: "Business",
  politics: "Politics",
  sports: "Sports",
};

// ---------------------------------------------------------------------------
// Shell cache — stores the RAW empty/static index.html only.
// Never cache a version that already has article content injected, or you
// will serve one article's metadata under a different article's URL.
// ---------------------------------------------------------------------------
let cachedShell: string | null = null;

async function getIndexHtml(request: Request): Promise<string> {
  if (cachedShell) return cachedShell;
  const res = await fetch(new URL("/index.html", request.url));
  if (!res.ok) {
    throw new Error(`Failed to fetch index.html: ${res.status}`);
  }
  cachedShell = await res.text();
  return cachedShell;
}

function timeoutSignal(ms: number): { signal?: AbortSignal } {
  return typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
    ? { signal: AbortSignal.timeout(ms) }
    : {};
}

// ---------------------------------------------------------------------------
// HTML escaping & head/root helpers
// ---------------------------------------------------------------------------
function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function stripAdsenseScript(html: string): string {
  return html
    .replace(/<!--\s*Google AdSense\s*-->\s*/gi, "")
    .replace(/<script[^>]+googlesyndication\.com\/pagead\/js\/adsbygoogle\.js[^>]*>\s*<\/script>/gi, "");
}

function replaceRootHtml(html: string, innerHtml: string): string {
  const rootWithShellPattern = /<div id="root">[\s\S]*?<\/div>(?=\s*(?:<script\b|<\/body>))/i;
  if (rootWithShellPattern.test(html)) {
    return html.replace(rootWithShellPattern, `<div id="root">${innerHtml}</div>`);
  }
  return html.replace('<div id="root"></div>', `<div id="root">${innerHtml}</div>`);
}

function injectHeadAndRoot(
  html: string,
  headTags: string,
  bodyHtml?: string,
  options?: { stripAds?: boolean; extraHeadScripts?: string }
): string {
  let updated = html.replace(/<title>[^<]*<\/title>/i, "");
  if (options?.stripAds) {
    updated = stripAdsenseScript(updated);
  }
  const extra = options?.extraHeadScripts ? `\n  ${options.extraHeadScripts}` : "";
  updated = updated.replace("</head>", `  ${headTags}${extra}\n</head>`);
  if (bodyHtml !== undefined) {
    updated = replaceRootHtml(updated, bodyHtml);
  }
  return updated;
}

// ---------------------------------------------------------------------------
// Article row shape returned from Supabase
// ---------------------------------------------------------------------------
interface ArticleRow {
  id?: string;
  slug: string;
  title: string;
  seo_title: string | null;
  meta_description: string | null;
  excerpt: string | null;
  content: string | null;
  image_url: string | null;
  published_at: string | null;
  category_slug: string;
  keywords: string[] | null;
  allow_indexing: boolean;
  source_name?: string | null;
  source_url?: string | null;
}

async function fetchLatestArticles(category?: string, limit = 10): Promise<ArticleRow[]> {
  const categoryFilter = category ? `&category_slug=eq.${encodeURIComponent(category)}` : "";
  const apiUrl =
    `${SUPABASE_URL}/rest/v1/articles` +
    `?select=slug,title,excerpt,published_at,category_slug,source_name` +
    `&is_published=eq.true` +
    `&allow_indexing=eq.true` +
    categoryFilter +
    `&order=published_at.desc` +
    `&limit=${limit}`;

  const res = await fetch(apiUrl, {
    headers: {
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
      Accept: "application/json",
    },
    ...timeoutSignal(1800),
  });
  if (!res.ok) return [];
  const data = await res.json();
  return Array.isArray(data) ? (data as ArticleRow[]) : [];
}

function buildListingBodyHtml(heading: string, intro: string, articles: ArticleRow[]): string {
  const items = articles
    .map((a) => {
      const catName = CATEGORY_DISPLAY[a.category_slug] || a.category_slug;
      const href = `/${escapeHtml(a.category_slug)}/${escapeHtml(a.slug)}`;
      const dateText = a.published_at
        ? new Date(a.published_at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })
        : "";
      const summary = a.excerpt ? `<p>${escapeHtml(a.excerpt)}</p>` : "";
      return `<article><span>${escapeHtml(catName)}</span>${dateText ? ` · <time>${escapeHtml(dateText)}</time>` : ""}<h2><a href="${href}">${escapeHtml(a.title)}</a></h2>${summary}</article>`;
    })
    .join("\n");

  return `<div class="vn-static-shell"><header><a href="/"><strong>VioNews</strong></a><nav><a href="/world">World</a> <a href="/technology">Technology</a> <a href="/business">Business</a> <a href="/politics">Politics</a> <a href="/sports">Sports</a></nav></header><main><h1>${escapeHtml(heading)}</h1><p>${escapeHtml(intro)}</p><section>${items}</section><p><a href="/about">About</a> · <a href="/team">Editorial Team</a> · <a href="/contact">Contact</a> · <a href="/privacy-policy">Privacy Policy</a></p></main></div>`;
}

// ---------------------------------------------------------------------------
// Build all <head> tags for an article.
// React never reconciles <head> tags — zero hydration mismatch risk.
// useDocumentMeta in ArticlePage will overwrite these client-side, but
// Googlebot sees the correct values in the initial HTML response.
// ---------------------------------------------------------------------------
function buildArticleHeadTags(article: ArticleRow): string {
  const canonical = `${SITE_URL}/${article.category_slug}/${article.slug}`;
  const displayTitle = escapeHtml(article.seo_title || article.title);
  const description = escapeHtml(
    (article.meta_description || article.excerpt || article.title).substring(0, 155)
  );
  const image = article.image_url
    ? escapeHtml(article.image_url)
    : `${SITE_URL}/og-default.png`;
  const pubDate = article.published_at
    ? new Date(article.published_at).toISOString()
    : new Date().toISOString();
  const catName = CATEGORY_DISPLAY[article.category_slug] || article.category_slug;
  // allow_indexing defaults to true when null/undefined
  const robotsContent =
    article.allow_indexing !== false ? "index, follow" : "noindex, follow";

  // JSON-LD: NewsArticle schema.
  // safeJsonLd() is used instead of JSON.stringify() — see its comment for why.
  const newsArticleJsonLd = safeJsonLd({
    "@context": "https://schema.org",
    "@type": "NewsArticle",
    headline: article.title,
    description: article.meta_description || article.excerpt || article.title,
    image: [article.image_url || `${SITE_URL}/og-default.png`],
    datePublished: pubDate,
    dateModified: pubDate,
    author: {
      "@type": "Person",
      name: "VioNews Staff",
      url: `${SITE_URL}/team`,
    },
    publisher: {
      "@type": "Organization",
      name: "VioNews",
      url: SITE_URL,
      logo: { "@type": "ImageObject", url: `${SITE_URL}/favicon.png` },
    },
    mainEntityOfPage: { "@type": "WebPage", "@id": canonical },
    url: canonical,
    keywords: Array.isArray(article.keywords)
      ? article.keywords.join(", ")
      : catName,
    articleSection: catName,
  });

  // JSON-LD: BreadcrumbList schema.
  const breadcrumbJsonLd = safeJsonLd({
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Home", item: SITE_URL },
      {
        "@type": "ListItem",
        position: 2,
        name: catName,
        item: `${SITE_URL}/${article.category_slug}`,
      },
      { "@type": "ListItem", position: 3, name: article.title },
    ],
  });

  return [
    `<title>${displayTitle} | VioNews</title>`,
    // Core meta
    `<meta name="description" content="${description}" />`,
    `<link rel="canonical" href="${escapeHtml(canonical)}" />`,
    `<meta name="robots" content="${robotsContent}" />`,
    // Open Graph
    `<meta property="og:type" content="article" />`,
    `<meta property="og:title" content="${displayTitle}" />`,
    `<meta property="og:description" content="${description}" />`,
    `<meta property="og:url" content="${escapeHtml(canonical)}" />`,
    `<meta property="og:image" content="${image}" />`,
    `<meta property="og:site_name" content="VioNews" />`,
    `<meta property="article:published_time" content="${pubDate}" />`,
    `<meta property="article:section" content="${escapeHtml(catName)}" />`,
    // Twitter Card
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${displayTitle}" />`,
    `<meta name="twitter:description" content="${description}" />`,
    `<meta name="twitter:image" content="${image}" />`,
    // Structured data
    `<script type="application/ld+json">${newsArticleJsonLd}</script>`,
    `<script type="application/ld+json">${breadcrumbJsonLd}</script>`,
  ].join("\n  ");
}

// ---------------------------------------------------------------------------
// Serialize an object as JSON-LD safe for embedding inside a <script> tag.
// JSON.stringify alone does NOT escape </script>, which the HTML parser
// treats as the end of the script block — breaking the page and creating
// a potential XSS vector with scraped content that can contain anything.
// Replacing </ with <\/ is valid JSON (the slash is not a special character)
// and safe HTML (the HTML parser no longer sees </script>).
// ---------------------------------------------------------------------------
function safeJsonLd(obj: unknown): string {
  return JSON.stringify(obj).replace(/<\//g, "<\\/");
}

function buildArticleInitialScript(article: ArticleRow): string {
  const catName = CATEGORY_DISPLAY[article.category_slug] || article.category_slug;
  const initialObj = {
    id: article.id || article.slug,
    title: article.title,
    excerpt: article.excerpt || article.title,
    content: article.content || article.excerpt || article.title,
    category: catName,
    categorySlug: article.category_slug,
    date: article.published_at
      ? new Date(article.published_at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })
      : new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }),
    time: "5 min read",
    image: article.image_url || `${SITE_URL}/og-default.png`,
    author: "VioNews Staff",
    authorRole: "Correspondent",
    slug: article.slug,
    source: article.source_name || undefined,
    link: article.source_url || undefined,
    allowIndexing: article.allow_indexing !== false,
  };
  return `<script>window.__INITIAL_ARTICLE__=${safeJsonLd(initialObj)};</script>`;
}

function buildArticleBodyHtml(article: ArticleRow): string {
  const catName = CATEGORY_DISPLAY[article.category_slug] || article.category_slug;
  const displayTitle = escapeHtml(article.seo_title || article.title);
  const rawContent = article.content || article.excerpt || article.title;
  const paragraphs = rawContent
    .split(/\n+/)
    .filter((p) => p.trim())
    .map((p) => `<p class="mb-4 text-foreground/90 leading-relaxed text-base md:text-lg">${escapeHtml(p.trim())}</p>`)
    .join("\n");
  const pubDate = article.published_at
    ? new Date(article.published_at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })
    : "";
  const sourceNote =
    article.source_name && !article.source_name.toLowerCase().includes("vionews")
      ? `<p class="mt-6 text-sm text-muted-foreground">Editorial synthesis by VioNews Staff. Background reporting context includes coverage from ${escapeHtml(article.source_name)}.</p>`
      : "";

  return `<div class="min-h-screen bg-background"><main class="container py-8"><article class="max-w-4xl mx-auto"><span class="news-category-badge mb-4 inline-block">${escapeHtml(catName)}</span><h1 class="news-headline text-2xl sm:text-3xl md:text-4xl lg:text-5xl mb-4 md:mb-6">${displayTitle}</h1><div class="flex items-center gap-4 text-sm text-muted-foreground pb-6 mb-6 border-b border-border"><span>By VioNews Staff</span>${pubDate ? `<span>• ${pubDate}</span>` : ""}</div>${article.image_url ? `<figure class="rounded-lg overflow-hidden mb-6"><img src="${escapeHtml(article.image_url)}" alt="${displayTitle}" class="w-full h-auto object-cover aspect-video" /></figure>` : ""}<div class="prose prose-lg max-w-none">${paragraphs}${sourceNote}</div></article></main></div>`;
}

function injectArticleHtml(html: string, headTags: string, article: ArticleRow): string {
  const scriptTag = buildArticleInitialScript(article);
  const bodyHtml = buildArticleBodyHtml(article);
  return injectHeadAndRoot(html, headTags, bodyHtml, {
    stripAds: article.allow_indexing === false,
    extraHeadScripts: scriptTag,
  });
}

// ---------------------------------------------------------------------------
// 404 Not Found — returned for paths that are not valid SPA routes.
// Never includes AdSense script.
// ---------------------------------------------------------------------------
const NOT_FOUND_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>404 Not Found | VioNews</title>
  <meta name="robots" content="noindex, nofollow" />
</head>
<body>
  <h1>404 — Page Not Found</h1>
  <p>The path you requested does not exist on VioNews.</p>
  <p>Looking for news? Try one of these:</p>
  <ul>
    <li><a href="/">Homepage</a></li>
    <li><a href="/sitemap.xml">Full sitemap (XML)</a></li>
    <li><a href="/llms.txt">LLMs.txt — agent index</a></li>
    <li><a href="/world">World news</a></li>
    <li><a href="/technology">Technology news</a></li>
    <li><a href="/business">Business news</a></li>
    <li><a href="/politics">Politics news</a></li>
    <li><a href="/sports">Sports news</a></li>
  </ul>
</body>
</html>`;

const NOT_FOUND_MD = `# 404 — Page Not Found

The path you requested does not exist on VioNews.

## Where to go

- [Homepage](https://vionews.in/)
- [Sitemap](https://vionews.in/sitemap.xml)
- [Agent index / LLMs.txt](https://vionews.in/llms.txt)
- [World news](https://vionews.in/world)
- [Technology news](https://vionews.in/technology)
- [Business news](https://vionews.in/business)
- [Politics news](https://vionews.in/politics)
- [Sports news](https://vionews.in/sports)
`;

// ---------------------------------------------------------------------------
// Trust anchor page definitions — injected into the full React shell so
// human visitors see styled pages AND crawlers without JS see 500+ chars.
// ---------------------------------------------------------------------------
interface TrustPageConfig {
  title: string;
  description: string;
  canonical: string;
  bodyHtml: string;
}

const TRUST_PAGES: Record<string, TrustPageConfig> = {
  "/about": {
    title: "About VioNews | Independent Digital News",
    description: "VioNews is an independent digital news platform covering world news, technology, business, politics and sports for global English-speaking readers.",
    canonical: "https://vionews.in/about",
    bodyHtml: `<main class="container py-12 max-w-3xl"><h1>About VioNews</h1><p>VioNews (vionews.in) is an independent English-language digital news platform founded in 2026. VioNews covers world news, technology, artificial intelligence, business, finance, politics, and sports, with a primary focus on US and international audiences.</p><p>Our mission is to deliver fast, accurate, and unbiased news coverage with original analysis across five key verticals: World &amp; International Affairs, Technology &amp; AI, Business &amp; Finance, Politics, and Sports. VioNews is an independent digital news website, not affiliated with any television network, political party, or corporate entity.</p><h2>Our Editorial Values</h2><ul><li><strong>Accuracy First:</strong> Every story is reviewed and clearly attributed before publication.</li><li><strong>Independence:</strong> We maintain editorial independence from commercial and political interests.</li><li><strong>Transparency:</strong> Corrections and editorial inquiries are handled openly via <a href="/contact">Contact Us</a>.</li></ul><p>Read about our <a href="/team">Editorial Team</a>, <a href="/privacy-policy">Privacy Policy</a>, and <a href="/terms-of-service">Terms of Service</a>.</p></main>`,
  },
  "/contact": {
    title: "Contact VioNews | Get in Touch",
    description: "Contact VioNews for editorial inquiries, corrections, partnership opportunities, or general feedback.",
    canonical: "https://vionews.in/contact",
    bodyHtml: `<main class="container py-12 max-w-3xl"><h1>Contact VioNews</h1><p>VioNews welcomes inquiries from readers, journalists, businesses, and partners. Please reach out using the contact details below.</p><h2>Editorial Inquiries &amp; Corrections</h2><p>For corrections, editorial feedback, or story tips, email <a href="mailto:contact@vionews.in">contact@vionews.in</a>. We review editorial correspondence and aim to respond within 2 business days.</p><h2>Partnerships &amp; Technical Support</h2><p>For content partnerships, advertising questions, or technical support on vionews.in, write to <a href="mailto:contact@vionews.in">contact@vionews.in</a> or follow updates on <a href="https://x.com/vionewsbusiness" rel="noopener">X (@vionewsbusiness)</a>.</p></main>`,
  },
  "/privacy-policy": {
    title: "Privacy Policy | VioNews",
    description: "VioNews privacy policy: how we collect, use, and protect your data when you visit vionews.in.",
    canonical: "https://vionews.in/privacy-policy",
    bodyHtml: `<main class="container py-12 max-w-3xl"><h1>Privacy Policy</h1><p>VioNews ("we", "us", or "our") operates https://vionews.in. This Privacy Policy explains how we collect, use, and protect information when you visit our website.</p><h2>Information We Collect &amp; How We Use It</h2><p>We collect information you send directly via email as well as standard usage telemetry (IP address, browser type, pages visited) through Google Analytics and Google Tag Manager to operate and improve our newsroom.</p><h2>Cookies &amp; Advertising</h2><p>VioNews uses cookies for analytics and Google AdSense advertising. Third-party vendors, including Google, use cookies to serve ads based on prior visits. You can manage cookie preferences in your browser settings.</p><h2>Your Rights &amp; Contact</h2><p>You may request access, correction, or deletion of personal information by contacting <a href="mailto:contact@vionews.in">contact@vionews.in</a>. See also our <a href="/about">About</a> and <a href="/terms-of-service">Terms of Service</a> pages.</p></main>`,
  },
};

// ---------------------------------------------------------------------------
// 410 Gone page — permanent removal signal to Google. Never includes AdSense.
// ---------------------------------------------------------------------------
const GONE_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Content Removed | VioNews</title>
  <meta name="robots" content="noindex, nofollow" />
</head>
<body>
  <h1>410 — Content Permanently Removed</h1>
  <p>This article has been permanently removed from VioNews.</p>
  <p><a href="/">Return to VioNews homepage</a></p>
</body>
</html>`;

// ---------------------------------------------------------------------------
// Helpers for static passthrough & 404 responses
// ---------------------------------------------------------------------------
function isStaticOrApiPath(pathname: string, parts: string[]): boolean {
  if (
    pathname === "/api" ||
    pathname.startsWith("/api/") ||
    pathname.startsWith("/_vercel/") ||
    pathname.startsWith("/_next/") ||
    pathname.startsWith("/assets/")
  ) {
    return true;
  }
  return parts.some((segment) => segment.includes("."));
}

function notFoundResponse(wantsMarkdown: boolean): Response {
  return new Response(wantsMarkdown ? NOT_FOUND_MD : NOT_FOUND_HTML, {
    status: 404,
    headers: {
      "Content-Type": wantsMarkdown ? "text/markdown; charset=utf-8" : "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, nofollow",
      "Vary": "Accept, Accept-Encoding",
    },
  });
}

// ---------------------------------------------------------------------------
// Middleware entry point
// ---------------------------------------------------------------------------
export default async function middleware(request: Request) {
  const url = new URL(request.url);
  const pathname = url.pathname;
  const normalizedPath = pathname !== "/" && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
  const parts = pathname.split("/").filter(Boolean);
  const accept = request.headers.get("Accept") || "";
  const wantsMarkdown = accept.includes("text/markdown");

  // ── /llms.txt — serve with correct Vary header for markdown negotiation ───
  if (normalizedPath === "/llms.txt") {
    const llmsRes = await fetch(new URL("/llms.txt", request.url));
    if (!llmsRes.ok) return next();
    const llmsText = await llmsRes.text();
    return new Response(llmsText, {
      status: 200,
      headers: {
        "Content-Type": wantsMarkdown ? "text/markdown; charset=utf-8" : "text/plain; charset=utf-8",
        "Vary": "Accept, Accept-Encoding",
        "Cache-Control": "public, max-age=3600, s-maxage=86400",
      },
    });
  }

  // ── Static files (/ads.txt, /robots.txt, /sitemap.xml, images) & APIs pass through ──
  if (isStaticOrApiPath(pathname, parts)) {
    return next();
  }

  // ── Utility/admin routes — strip AdSense and mark noindex ───────────────
  if (normalizedPath === "/search" || normalizedPath === "/admin" || normalizedPath.startsWith("/admin/")) {
    try {
      const html = await getIndexHtml(request);
      const tags = [
        `<title>${normalizedPath === "/search" ? "Search News" : "Admin"} | VioNews</title>`,
        `<meta name="robots" content="noindex, nofollow" />`,
      ].join("\n  ");
      return new Response(injectHeadAndRoot(html, tags, undefined, { stripAds: true }), {
        status: 200,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Robots-Tag": "noindex, nofollow",
        },
      });
    } catch {
      return next();
    }
  }

  // ── Trust anchor pages — inject into React shell so humans get CSS & bots get text ──
  const trustPage = TRUST_PAGES[normalizedPath];
  if (trustPage) {
    try {
      const html = await getIndexHtml(request);
      const tags = [
        `<title>${escapeHtml(trustPage.title)}</title>`,
        `<meta name="description" content="${escapeHtml(trustPage.description)}" />`,
        `<link rel="canonical" href="${escapeHtml(trustPage.canonical)}" />`,
        `<meta name="robots" content="index, follow" />`,
      ].join("\n  ");
      return new Response(injectHeadAndRoot(html, tags, trustPage.bodyHtml), {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "public, max-age=300, s-maxage=3600" },
      });
    } catch {
      return next();
    }
  }

  // ── Real HTTP 404 for unknown paths ───────────────────────────────────────
  if (parts.length > 0 && !KNOWN_PATHS.has(parts[0])) {
    return notFoundResponse(wantsMarkdown);
  }

  // ── Homepage (/) — pre-render latest headlines into #root ─────────────────
  if (parts.length === 0) {
    try {
      const [html, articles] = await Promise.all([
        getIndexHtml(request),
        fetchLatestArticles(undefined, 12),
      ]);
      if (articles.length > 0) {
        const listingHtml = buildListingBodyHtml(
          "Breaking News & Global Coverage",
          "VioNews is an independent digital news platform delivering original analysis and timely coverage across world events, technology, business, politics, and sports.",
          articles
        );
        const updated = replaceRootHtml(html, listingHtml);
        return new Response(updated, {
          status: 200,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "public, max-age=60, s-maxage=300",
          },
        });
      }
    } catch {
      // Fall back to static homepage shell
    }
    return next();
  }

  const [category, ...rest] = parts;
  if (!CATEGORIES.has(category)) return next();

  if (rest.length > 1) {
    return notFoundResponse(wantsMarkdown);
  }

  try {
    // ── Category page (/world, /sports, etc.) ──────────────────────────────
    if (rest.length === 0) {
      const [html, articles] = await Promise.all([
        getIndexHtml(request),
        fetchLatestArticles(category, 12),
      ]);
      const catName = CATEGORY_DISPLAY[category] || category;
      const canonical = `${SITE_URL}/${category}`;
      const tags = [
        `<title>${catName} News | VioNews</title>`,
        `<link rel="canonical" href="${escapeHtml(canonical)}" />`,
        `<meta name="robots" content="index, follow" />`,
      ].join("\n  ");
      const bodyHtml = articles.length > 0
        ? buildListingBodyHtml(
            `${catName} News`,
            `Latest ${catName.toLowerCase()} news, analysis, and global coverage on VioNews.`,
            articles
          )
        : undefined;
      return new Response(injectHeadAndRoot(html, tags, bodyHtml), {
        status: 200,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "public, max-age=60, s-maxage=300",
        },
      });
    }

    // ── Article page (/world/some-slug) ────────────────────────────────────
    if (rest.length === 1) {
      const slug = rest[0];

      const apiUrl =
        `${SUPABASE_URL}/rest/v1/articles` +
        `?select=id,slug,title,seo_title,meta_description,excerpt,content,image_url,published_at,category_slug,keywords,allow_indexing,source_name,source_url` +
        `&slug=eq.${encodeURIComponent(slug)}` +
        `&category_slug=eq.${encodeURIComponent(category)}` +
        `&is_published=eq.true` +
        `&limit=1`;

      const res = await fetch(apiUrl, {
        headers: {
          apikey: SUPABASE_ANON_KEY,
          Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
          Accept: "application/json",
        },
        ...timeoutSignal(2000),
      });

      if (res.ok) {
        const data = (await res.json()) as ArticleRow[];

        if (Array.isArray(data) && data.length > 0) {
          const html = await getIndexHtml(request);
          const tags = buildArticleHeadTags(data[0]);
          const isNoindex = data[0].allow_indexing === false;
          return new Response(injectArticleHtml(html, tags, data[0]), {
            status: 200,
            headers: {
              "Content-Type": "text/html; charset=utf-8",
              "Cache-Control": "public, max-age=60, s-maxage=300",
              ...(isNoindex ? { "X-Robots-Tag": "noindex, follow" } : {}),
            },
          });
        }

        // Article not in DB (or unpublished) → 410 Gone.
        return new Response(GONE_HTML, {
          status: 410,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "public, max-age=3600, s-maxage=86400",
            "X-Robots-Tag": "noindex, nofollow",
          },
        });
      }
    }

    return next();
  } catch {
    return next();
  }
}
