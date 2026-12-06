import { next } from "@vercel/edge";

export const config = {
  // Intercept routes to:
  // 1. Serve /llms.txt with Accept: text/markdown negotiation & Vary: Accept
  // 2. Pre-render trust anchor pages (/about, /contact, /privacy-policy)
  // 3. Return real HTTP 404 for unknown extensionless SPA paths
  // 4. Inject SEO metadata, body HTML, or 410 Gone for the five news categories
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
// Shell cache — stores the RAW empty index.html only.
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

// ---------------------------------------------------------------------------
// HTML escaping
// ---------------------------------------------------------------------------
function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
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
    : `${SITE_URL}/og-default.jpg`;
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
    image: [article.image_url || `${SITE_URL}/og-default.jpg`],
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
      logo: { "@type": "ImageObject", url: `${SITE_URL}/logo.png` },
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
    image: article.image_url || `${SITE_URL}/og-default.jpg`,
    author: "VioNews Staff",
    authorRole: "Correspondent",
    slug: article.slug,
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

  return `<div class="min-h-screen bg-background"><main class="container py-8"><article class="max-w-4xl mx-auto"><span class="news-category-badge mb-4 inline-block">${escapeHtml(catName)}</span><h1 class="news-headline text-2xl sm:text-3xl md:text-4xl lg:text-5xl mb-4 md:mb-6">${displayTitle}</h1><div class="flex items-center gap-4 text-sm text-muted-foreground pb-6 mb-6 border-b border-border"><span>By VioNews Staff</span>${pubDate ? `<span>• ${pubDate}</span>` : ""}</div>${article.image_url ? `<figure class="rounded-lg overflow-hidden mb-6"><img src="${escapeHtml(article.image_url)}" alt="${displayTitle}" class="w-full h-auto object-cover aspect-video" /></figure>` : ""}<div class="prose prose-lg max-w-none">${paragraphs}</div></article></main></div>`;
}

// ---------------------------------------------------------------------------
// Strip shell's placeholder <title> then inject tags before </head>
// and pre-rendered article body inside <div id="root">
// ---------------------------------------------------------------------------
function injectIntoHead(html: string, tags: string): string {
  const withoutTitle = html.replace(/<title>[^<]*<\/title>/i, "");
  return withoutTitle.replace("</head>", `  ${tags}\n</head>`);
}

function injectArticleHtml(html: string, headTags: string, article: ArticleRow): string {
  const scriptTag = buildArticleInitialScript(article);
  const bodyHtml = buildArticleBodyHtml(article);
  const withoutTitle = html.replace(/<title>[^<]*<\/title>/i, "");
  let updated = withoutTitle.replace("</head>", `  ${headTags}\n  ${scriptTag}\n</head>`);
  // Match either an empty <div id="root"></div> or the static homepage shell
  // that precedes the Vite entry <script> tag.
  const rootWithShellPattern = /<div id="root">[\s\S]*?<\/div>(?=\s*<script\b)/i;
  if (rootWithShellPattern.test(updated)) {
    updated = updated.replace(rootWithShellPattern, `<div id="root">${bodyHtml}</div>`);
  } else {
    updated = updated.replace('<div id="root"></div>', `<div id="root">${bodyHtml}</div>`);
  }
  return updated;
}

// ---------------------------------------------------------------------------
// 404 Not Found — returned for paths that are not valid SPA routes.
// Agents probing for resources receive an explicit 404 (never a 200 shell)
// with a short markdown body pointing at the sitemap and llms.txt.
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

// Markdown equivalent of NOT_FOUND_HTML — served when Accept: text/markdown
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
// Static trust-page HTML — pre-rendered for /about, /contact, /privacy-policy.
// AI crawlers see real content without JavaScript.
// ---------------------------------------------------------------------------
const ABOUT_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>About VioNews | Independent Digital News</title>
  <meta name="description" content="VioNews is an independent digital news platform covering world news, technology, business, politics and sports — updated every 30 minutes." />
  <link rel="canonical" href="https://vionews.in/about" />
  <meta name="robots" content="index, follow" />
</head>
<body>
  <header><a href="/"><strong>VioNews</strong></a></header>
  <main>
    <h1>About VioNews</h1>
    <p>VioNews (vionews.in) is an independent English-language digital news platform founded in 2026. VioNews covers world news, technology, artificial intelligence, business, finance, politics, and sports, with a primary focus on US and international audiences.</p>
    <p>VioNews publishes original reporting updated every 30 minutes, 24 hours a day. The platform is a digital-only news website, not affiliated with any television network, political party, or corporate entity.</p>
    <p>Our mission is to deliver fast, accurate, and unbiased news coverage that keeps readers informed about the stories that matter most. Founded with a commitment to editorial independence, VioNews provides comprehensive coverage across five key verticals: World &amp; International Affairs, Technology &amp; AI, Business &amp; Finance, Politics, and Sports.</p>
    <p>Our team of dedicated journalists and editors work around the clock to bring you breaking news, in-depth analysis, and expert commentary on the events shaping our world.</p>
    <h2>Our Values</h2>
    <ul>
      <li><strong>Accuracy First:</strong> Every story is fact-checked and verified before publication.</li>
      <li><strong>Independence:</strong> We maintain editorial independence from commercial and political interests.</li>
      <li><strong>Speed:</strong> Breaking news delivered as it happens, without sacrificing accuracy.</li>
      <li><strong>Accessibility:</strong> News should be available to everyone, everywhere.</li>
    </ul>
    <p>For inquiries, partnerships, or feedback, please visit our <a href="/contact">Contact page</a>.</p>
    <p>Machine-readable resources: <a href="/sitemap.xml">Sitemap</a> · <a href="/llms.txt">LLMs.txt</a> · <a href="/robots.txt">Robots.txt</a></p>
  </main>
  <footer><p>&copy; 2026 VioNews. All rights reserved. <a href="/privacy-policy">Privacy Policy</a> · <a href="/terms-of-service">Terms of Service</a></p></footer>
</body>
</html>`;

const CONTACT_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Contact VioNews | Get in Touch</title>
  <meta name="description" content="Contact VioNews for editorial inquiries, partnership opportunities, advertising, or general feedback about our news coverage." />
  <link rel="canonical" href="https://vionews.in/contact" />
  <meta name="robots" content="index, follow" />
</head>
<body>
  <header><a href="/"><strong>VioNews</strong></a></header>
  <main>
    <h1>Contact VioNews</h1>
    <p>VioNews welcomes inquiries from readers, journalists, businesses, and partners. Please use the appropriate contact method below based on the nature of your inquiry.</p>
    <h2>Editorial Inquiries</h2>
    <p>For corrections, editorial feedback, or story tips, email us at <a href="mailto:contact@vionews.in">contact@vionews.in</a>. We review all editorial correspondence and aim to respond within 2 business days.</p>
    <h2>Partnership &amp; Advertising</h2>
    <p>For advertising opportunities, content partnerships, or commercial inquiries, contact our business team at <a href="mailto:contact@vionews.in">contact@vionews.in</a>.</p>
    <h2>Technical Support</h2>
    <p>If you encounter a technical issue with the VioNews website, please email <a href="mailto:contact@vionews.in">contact@vionews.in</a> with a description of the problem and the URL you were visiting.</p>
    <h2>Social Media</h2>
    <p>Follow VioNews on <a href="https://x.com/vionewsbusiness" rel="noopener">X (Twitter) @vionewsbusiness</a> for breaking news alerts and editorial updates.</p>
    <p>VioNews is headquartered in the United States and serves a global English-speaking audience.</p>
  </main>
  <footer><p>&copy; 2026 VioNews. All rights reserved. <a href="/privacy-policy">Privacy Policy</a> · <a href="/terms-of-service">Terms of Service</a></p></footer>
</body>
</html>`;

const PRIVACY_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Privacy Policy | VioNews</title>
  <meta name="description" content="VioNews privacy policy: how we collect, use, and protect your data when you visit vionews.in." />
  <link rel="canonical" href="https://vionews.in/privacy-policy" />
  <meta name="robots" content="index, follow" />
</head>
<body>
  <header><a href="/"><strong>VioNews</strong></a></header>
  <main>
    <h1>Privacy Policy</h1>
    <p><em>Last updated: January 2026</em></p>
    <p>VioNews ("we", "us", or "our") operates the website https://vionews.in. This Privacy Policy explains how we collect, use, disclose, and protect your information when you visit our website.</p>
    <h2>Information We Collect</h2>
    <p>We collect information you provide directly (such as when you contact us), as well as information collected automatically when you visit our site, including IP address, browser type, pages visited, and time spent on pages. This data is collected via Google Analytics and Google Tag Manager.</p>
    <h2>How We Use Your Information</h2>
    <p>We use collected data to operate and improve our website, analyze traffic patterns, display relevant advertising through Google AdSense, and respond to inquiries. We do not sell your personal information to third parties.</p>
    <h2>Cookies</h2>
    <p>VioNews uses cookies for analytics (Google Analytics) and advertising (Google AdSense). You can control cookie settings through your browser. Disabling cookies may affect website functionality.</p>
    <h2>Third-Party Services</h2>
    <p>Our website uses Google Analytics, Google Tag Manager, Google AdSense, and Vercel for hosting. These services have their own privacy policies. We encourage you to review them.</p>
    <h2>Data Retention</h2>
    <p>Analytics data is retained for 26 months per Google Analytics default settings. We do not store personal data beyond what is required for operating our contact systems.</p>
    <h2>Your Rights</h2>
    <p>You have the right to access, correct, or delete personal data we hold about you. To exercise these rights, contact us at <a href="mailto:contact@vionews.in">contact@vionews.in</a>.</p>
    <h2>Contact</h2>
    <p>For privacy-related questions, email <a href="mailto:contact@vionews.in">contact@vionews.in</a>.</p>
  </main>
  <footer><p>&copy; 2026 VioNews. All rights reserved. <a href="/about">About</a> · <a href="/contact">Contact</a> · <a href="/terms-of-service">Terms of Service</a></p></footer>
</body>
</html>`;

const TRUST_PAGE_HTML: Record<string, string> = {
  "/about": ABOUT_HTML,
  "/contact": CONTACT_HTML,
  "/privacy-policy": PRIVACY_HTML,
};

// ---------------------------------------------------------------------------
// 410 Gone page — permanent removal signal to Google.
// Google drops 410s faster than 404s. Cache aggressively at the CDN edge.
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
  // Files with extensions (/ads.txt, /robots.txt, /sitemap.xml, /favicon.png, etc.)
  // must pass through to Vercel static hosting or vercel.json rewrites.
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

  // ── Trust anchor pages — pre-rendered static HTML for AI crawlers ─────────
  const trustHtml = TRUST_PAGE_HTML[normalizedPath];
  if (trustHtml) {
    return new Response(trustHtml, {
      status: 200,
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "public, max-age=300, s-maxage=3600" },
    });
  }

  // ── Real HTTP 404 for unknown paths ───────────────────────────────────────
  // vercel.json serves index.html (HTTP 200) for every extensionless path —
  // agents probing for resources conclude every path exists. Intercept here first.
  if (parts.length > 0 && !KNOWN_PATHS.has(parts[0])) {
    return notFoundResponse(wantsMarkdown);
  }

  // ── Category / article handling ───────────────────────────────────────────
  if (parts.length === 0) return next();

  const [category, ...rest] = parts;
  if (!CATEGORIES.has(category)) return next();

  if (rest.length > 1) {
    return notFoundResponse(wantsMarkdown);
  }

  try {
    // ── Category page (/world, /sports, etc.) ──────────────────────────────
    if (rest.length === 0) {
      const html = await getIndexHtml(request);
      const catName = CATEGORY_DISPLAY[category] || category;
      const canonical = `${SITE_URL}/${category}`;
      const tags = [
        `<title>${catName} News | VioNews</title>`,
        `<link rel="canonical" href="${escapeHtml(canonical)}" />`,
        `<meta name="robots" content="index, follow" />`,
      ].join("\n  ");
      return new Response(injectIntoHead(html, tags), {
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

      // Fetch full article metadata + content — used for head & body pre-rendering
      const apiUrl =
        `${SUPABASE_URL}/rest/v1/articles` +
        `?select=id,slug,title,seo_title,meta_description,excerpt,content,image_url,published_at,category_slug,keywords,allow_indexing` +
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
        ...(typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
          ? { signal: AbortSignal.timeout(2000) }
          : {}),
      });

      if (res.ok) {
        const data = (await res.json()) as ArticleRow[];

        if (Array.isArray(data) && data.length > 0) {
          // Article exists — inject full <head> metadata, initial state, and pre-rendered body HTML.
          // React hydrates smoothly on top; Googlebot sees full article text immediately in raw HTML.
          const html = await getIndexHtml(request);
          const tags = buildArticleHeadTags(data[0]);
          return new Response(injectArticleHtml(html, tags, data[0]), {
            status: 200,
            headers: {
              "Content-Type": "text/html; charset=utf-8",
              "Cache-Control": "public, max-age=60, s-maxage=300",
            },
          });
        }

        // Article not in DB → 410 Gone.
        // INVARIANT: this branch is only reachable when res.ok === true AND
        // data is a confirmed empty array. Timeouts throw (caught → next()),
        // non-2xx responses skip this block (res.ok is false → next()).
        // Never move this outside the `if (res.ok)` guard.
        // Long CDN cache is correct — permanently removed content stays gone.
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

    // Supabase fetch failed — fall through to SPA
    return next();
  } catch {
    // On any error fall through to SPA — never break the live site
    return next();
  }
}
