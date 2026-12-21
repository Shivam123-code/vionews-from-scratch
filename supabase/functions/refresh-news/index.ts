import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

interface NewsDataArticle {
  article_id: string;
  title: string;
  link: string;
  description: string | null;
  content: string | null;
  pubDate: string;
  image_url: string | null;
  source_name: string;
  creator: string[] | null;
  category: string[];
  country: string[];
}

interface NewsDataResponse {
  status: string;
  totalResults: number;
  results: NewsDataArticle[];
  nextPage?: string;
}

const CATEGORIES = ['world', 'business', 'technology', 'politics', 'sports'];

const CATEGORY_DISPLAY: Record<string, string> = {
  world: 'World',
  business: 'Business',
  technology: 'Technology',
  politics: 'Politics',
  sports: 'Sports',
};

const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
const LOVABLE_AI_URL = 'https://ai.gateway.lovable.dev/v1/chat/completions';

// Non-news blogs, forums, and paywall-truncated sources that trigger AdSense
// "replicated content" or "low-value content" policy violations.
const BLOCKED_SOURCE_NAMES = [
  'dev community',
  'dev.to',
  'medium',
  'substack',
  'reddit',
  'slashdot',
  'thedailywtf',
  'youtube',
  'github',
];

const BLOCKED_SOURCE_DOMAINS = [
  'dev.to',
  'medium.com',
  'substack.com',
  'reddit.com',
  'wordpress.com',
  'blogspot.com',
  'github.com',
  'youtube.com',
];

const PERSONAL_BLOG_TITLE_PATTERNS = [
  /\bhow i\b/i,
  /\bwhy i\b/i,
  /\bwhat i learned\b/i,
  /\bgave me\b/i,
  /\bmy app\b/i,
  /\byour app\b/i,
  /\bi built\b/i,
];

const SYSTEM_PROMPT = `You are a senior news journalist at VioNews, a professional digital news platform for US readers. You write original, factual, engaging news reporting.

STRICT RULES:
- Write 100% original journalism. NEVER copy phrases or sentences from any source summary.
- Use the provided topic and summary ONLY as factual background leads — synthesize in completely fresh wording.
- Write in third person for a US English-speaking audience. NEVER use first-person ("I", "me", "my", "we") unless inside a verified quotation.
- Use journalistic tone: neutral, factual, analytical.
- NEVER use filler phrases: "As an AI", "According to our system", "In conclusion", "In summary", "It remains to be seen", "Only time will tell".
- Vary your opening sentence structure — do NOT restate the headline and do NOT start with the subject's name.
- Do not fabricate quotes, statistics, or eyewitness claims.`;

function buildArticlePrompt(title: string, description: string, category: string, sourceName: string): string {
  return `Write an original news analysis article based on this developing topic:

TOPIC: ${title}
BACKGROUND SUMMARY: ${description}
CATEGORY: ${category}
REPORTING SOURCE: ${sourceName}

Write 5-6 plain-text paragraphs totaling 500-650 words:
Paragraph 1: Original lead — do NOT restate the headline and do NOT copy the background summary wording. Cover what happened, who is involved, when, and where.
Paragraph 2: Broader context and background — relevant history, precedent, or industry/policy factors.
Paragraph 3: Why this matters to US and global readers — economic, policy, consumer, or technological impact.
Paragraph 4: Begin with "What this means:" and provide original VioNews editorial analysis of the practical implications, clearly attributing the initial reporting to ${sourceName}.
Paragraph 5: Forward outlook — what analysts, regulators, or stakeholders are watching next.
Paragraph 6: Begin with "VioNews Perspective:" and close with an independent editorial synthesis of the broader trend.

Separate paragraphs with double newlines. Do NOT include markdown headings, bullet points, or HTML tags.`;
}

function buildSeoPrompt(title: string, description: string, category: string): string {
  return `Based on this news article topic, generate SEO metadata:

TOPIC: ${title}
SUMMARY: ${description}
SOURCE CATEGORY (may be wrong): ${category}

Requirements:
- seo_title: 60-90 characters, keyword-rich, compelling for search results. Do NOT truncate mid-word.
- meta_description: Exactly 150-155 characters, includes primary keyword, compelling click-through.
- slug: Lowercase, hyphenated, clean URL slug. Example format: openai-releases-gpt5-update. NO trailing numbers or hyphens.
- keywords: Array of exactly 5-7 relevant keywords/phrases for this article.
- category: Assign the most accurate category from: world, technology, business, politics, sports. Base it on article content, not source category.`;
}

function buildFaqPrompt(title: string, content: string, category: string): string {
  const body = (content || '').slice(0, 3000);
  return `You are a news editor writing a FAQ section for a news article.

TITLE: ${title}
CATEGORY: ${category}
ARTICLE:
${body}

Generate exactly 4 specific FAQs a reader would have after reading this article. Each answer must be 2-3 sentences (max 60 words), factual, and grounded in the article. Avoid generic questions.

Respond ONLY with valid JSON: {"faq":[{"question":"...","answer":"..."},{"question":"...","answer":"..."},{"question":"...","answer":"..."},{"question":"...","answer":"..."}]}`;
}

function titlesSimilar(title1: string, title2: string): boolean {
  const normalize = (t: string) => t.toLowerCase().replace(/[^a-z0-9\s]/g, '').split(/\s+/).filter(w => w.length > 3);
  const words1 = normalize(title1);
  const words2 = normalize(title2);
  if (words1.length === 0 || words2.length === 0) return false;
  const overlap = words1.filter(w => words2.includes(w)).length;
  const similarity = overlap / Math.max(words1.length, words2.length);
  return similarity > 0.6;
}

function isBlockedSource(sourceName: string, sourceUrl: string, title: string, description: string): boolean {
  const srcLower = (sourceName || '').toLowerCase();
  const urlLower = (sourceUrl || '').toLowerCase();
  const combined = `${title} ${description}`.toLowerCase();

  if (BLOCKED_SOURCE_NAMES.some(b => srcLower.includes(b))) return true;
  if (BLOCKED_SOURCE_DOMAINS.some(d => urlLower.includes(d))) return true;
  if (PERSONAL_BLOG_TITLE_PATTERNS.some(re => re.test(title))) return true;
  if (combined.includes('only available in paid plan') || combined.includes('available in paid plan')) return true;
  return false;
}

function isTooSimilarToSource(generated: string, sourceText: string): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  const gNorm = norm(generated);
  const sNorm = norm(sourceText);
  if (!gNorm || !sNorm) return true;

  // Check prefix match (the #1 signature of raw fallback dumps)
  const prefixLen = Math.min(80, sNorm.length);
  if (prefixLen >= 40 && gNorm.startsWith(sNorm.slice(0, prefixLen))) return true;

  // Check 5-word shingle overlap against source summary
  const gWords = gNorm.split(' ');
  const sWords = sNorm.split(' ');
  if (sWords.length < 10 || gWords.length < 10) return false;

  const sourceShingles = new Set<string>();
  for (let i = 0; i <= sWords.length - 5; i++) {
    sourceShingles.add(sWords.slice(i, i + 5).join(' '));
  }
  let shared = 0;
  for (let i = 0; i <= gWords.length - 5; i++) {
    if (sourceShingles.has(gWords.slice(i, i + 5).join(' '))) shared++;
  }
  const overlapRatio = shared / Math.max(1, sourceShingles.size);
  return overlapRatio > 0.25;
}

function buildOriginalExcerpt(generatedContent: string): string {
  const firstPara = generatedContent.split(/\n+/).map(p => p.trim()).find(Boolean) || generatedContent;
  return firstPara.length > 260 ? `${firstPara.slice(0, 257).trimEnd()}...` : firstPara;
}

function cleanSlug(raw: string): string {
  let slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  slug = slug.replace(/(-\d+)+$/, '').replace(/-$/, '');
  slug = slug.replace(/-?\d{6,}-?/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  return slug || 'article';
}

const SLUG_SUFFIXES = ['latest', 'update', 'report', 'recap', 'details', 'analysis', 'insight', 'brief', 'roundup', 'overview'];

function makeUniqueSlug(baseSlug: string, existingSlugs: Set<string>): string {
  if (!existingSlugs.has(baseSlug)) return baseSlug;
  for (const suffix of SLUG_SUFFIXES) {
    const candidate = `${baseSlug}-${suffix}`;
    if (!existingSlugs.has(candidate)) return candidate;
  }
  return `${baseSlug}-${Date.now().toString(36).slice(-4)}`;
}

const CATEGORY_KEYWORDS: Record<string, string[]> = {
  politics: [
    'white house', 'oval office', 'executive order', 'state department',
    'attorney general', 'supreme court', 'congress', 'senate', 'house of representatives',
    'department of justice', 'pentagon', 'cia', 'fbi', 'nsa',
    'trump', 'biden', 'harris', 'democrat', 'republican', 'gop',
    'maga', 'administration', 'cabinet', 'governor', 'mayor', 'senator',
    'election', 'vote', 'ballot', 'campaign', 'poll', 'primary', 'midterm',
    'legislation', 'bill passed', 'filibuster', 'impeach', 'veto', 'pardon',
    'sanction', 'rally', 'debate', 'inauguration',
    'zelensky', 'putin', 'netanyahu', 'xi jinping', 'nato', 'un security council',
    'diplomatic', 'ambassador', 'treaty', 'ceasefire', 'foreign policy',
    'immigration policy', 'border policy', 'tariff', 'trade deal',
    'indicted', 'charged', 'prosecution', 'federal charges',
  ],
  world: [
    'united nations', 'european union', 'middle east', 'ukraine', 'russia', 'gaza', 'israel',
    'china', 'india', 'iran', 'north korea', 'africa', 'asia', 'europe',
    'earthquake', 'tsunami', 'cyclone', 'humanitarian', 'refugee', 'summit',
    'foreign minister', 'prime minister', 'parliament', 'geopolitical',
  ],
  business: [
    'stock market', 'wall street', 'nasdaq', 'dow jones', 's&p 500', 'federal reserve',
    'interest rate', 'inflation', 'gdp', 'recession', 'earnings', 'quarterly revenue',
    'ipo', 'merger', 'acquisition', 'bankruptcy', 'layoffs', 'supply chain',
    'oil price', 'crude oil', 'cryptocurrency', 'bitcoin', 'sec filing', 'antitrust',
  ],
  technology: [
    'artificial intelligence', 'openai', 'anthropic', 'gemini', 'chatgpt', 'llm',
    'semiconductor', 'nvidia', 'apple', 'microsoft', 'google', 'meta', 'amazon',
    'cybersecurity', 'data breach', 'ransomware', 'cloud computing', 'quantum',
    'robotics', 'autonomous vehicle', 'space launch', 'nasa', 'spacex', 'software',
  ],
  sports: [
    'nfl', 'nba', 'mlb', 'nhl', 'fifa', 'world cup', 'olympics', 'premier league',
    'champions league', 'formula 1', 'grand prix', 'tennis', 'wimbledon', 'us open',
    'cricket', 'super bowl', 'playoffs', 'championship', 'tournament', 'coach',
    'quarterback', 'touchdown', 'goal scored', 'transfer window',
  ],
};

const VALID_CATEGORIES = new Set(CATEGORIES);

function recategorize(title: string, description: string, fallbackCategory: string): string {
  const text = `${title} ${description}`.toLowerCase();
  let bestCat = fallbackCategory;
  let bestScore = 0;

  for (const [cat, keywords] of Object.entries(CATEGORY_KEYWORDS)) {
    let score = 0;
    for (const kw of keywords) {
      if (text.includes(kw)) {
        score += kw.includes(' ') ? 2 : 1;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestCat = cat;
    }
  }

  return bestScore >= 2 ? bestCat : fallbackCategory;
}

const LOCAL_NEWS_KEYWORDS = [
  'county fair', 'school board', 'city council', 'municipal', 'zoning board',
  'sheriff blotter', 'obituary', 'obituaries', 'high school football',
  'high school basketball', 'local weather', 'traffic alert', 'boil water',
];

function isHyperLocalNews(title: string, description: string): boolean {
  const text = `${title} ${description}`.toLowerCase();
  return LOCAL_NEWS_KEYWORDS.some(kw => text.includes(kw));
}

function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(w => w.length > 0).length;
}

async function callAiCompletion(
  groqKey: string | undefined,
  lovableKey: string | undefined,
  messages: { role: string; content: string }[],
  maxTokens: number,
  temperature: number
): Promise<string> {
  const providers: { url: string; key: string; model: string }[] = [];
  if (groqKey) providers.push({ url: GROQ_URL, key: groqKey, model: 'llama-3.3-70b-versatile' });
  if (lovableKey) providers.push({ url: LOVABLE_AI_URL, key: lovableKey, model: 'google/gemini-3-flash-preview' });

  let lastErr: Error | null = null;
  for (const p of providers) {
    try {
      const response = await fetch(p.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${p.key}`,
        },
        body: JSON.stringify({
          model: p.model,
          messages,
          max_tokens: maxTokens,
          temperature,
        }),
      });

      if (response.ok) {
        const data = await response.json();
        const content = data.choices?.[0]?.message?.content?.trim();
        if (content) return content;
      } else {
        const errText = await response.text();
        lastErr = new Error(`AI gateway (${p.model}) returned ${response.status}: ${errText.substring(0, 100)}`);
      }
    } catch (err) {
      lastErr = err instanceof Error ? err : new Error(String(err));
    }
  }
  throw lastErr || new Error('No AI provider configured');
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const apiKey = Deno.env.get('NEWSDATA_API_KEY');
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    const groqApiKey = Deno.env.get('GROQ_API_KEY');
    const lovableApiKey = Deno.env.get('LOVABLE_API_KEY');

    if (!apiKey || !supabaseUrl || !supabaseServiceKey) {
      console.error('Missing required environment variables');
      return new Response(
        JSON.stringify({ success: false, error: 'Configuration error' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Never run ingestion without an AI rewriting key — prevents raw copied descriptions
    // from ever entering the database as fallback content.
    if (!groqApiKey && !lovableApiKey) {
      console.error('No AI API key configured (GROQ_API_KEY or LOVABLE_API_KEY required)');
      return new Response(
        JSON.stringify({ success: false, error: 'AI generation key is required; refusing raw feed fallback' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    let autoPublish = true;
    const { data: settingRow } = await supabase
      .from('settings')
      .select('value')
      .eq('key', 'auto_publish')
      .maybeSingle();
    if (settingRow) {
      autoPublish = settingRow.value === 'true';
    }

    const url = new URL(req.url);
    const requestedCategory = url.searchParams.get('category');
    const categoriesToFetch = requestedCategory ? [requestedCategory] : CATEGORIES;

    const { data: existingArticles } = await supabase
      .from('articles')
      .select('title, slug')
      .order('created_at', { ascending: false })
      .limit(500);
    const existingTitles = (existingArticles || []).map((a: any) => a.title);
    const existingSlugs = new Set((existingArticles || []).map((a: any) => a.slug));

    let totalInserted = 0;
    let totalSkipped = 0;
    const errors: string[] = [];

    for (const category of categoriesToFetch) {
      try {
        console.log(`Fetching ${category} news...`);

        const apiUrl = `https://newsdata.io/api/1/latest?apikey=${apiKey}&language=en&country=us,gb,au,ca,nz&category=${category}`;
        const response = await fetch(apiUrl);
        const data: NewsDataResponse = await response.json();

        if (!response.ok || data.status !== 'success') {
          console.error(`API error for ${category}:`, data);
          errors.push(`Failed to fetch ${category}`);
          continue;
        }

        if (!data.results || data.results.length === 0) {
          continue;
        }

        for (const article of data.results) {
          if (!article.title || !article.description) continue;

          if (isBlockedSource(article.source_name || '', article.link || '', article.title, article.description || '')) {
            console.log(`Skipped blocked/non-news source (${article.source_name}): ${article.title.substring(0, 50)}`);
            totalSkipped++;
            continue;
          }

          if (isHyperLocalNews(article.title, article.description || '')) {
            totalSkipped++;
            continue;
          }

          const isDuplicate = existingTitles.some(existing => titlesSimilar(existing, article.title));
          if (isDuplicate) {
            totalSkipped++;
            continue;
          }

          existingTitles.push(article.title);

          let generatedContent = '';
          let seoTitle = article.title;
          let metaDescription = '';
          let slug = cleanSlug(article.title.substring(0, 80));
          let keywords: string[] = [category];
          let faq: { question: string; answer: string }[] = [];
          let aiCategory: string | null = null;

          try {
            generatedContent = await callAiCompletion(
              groqApiKey,
              lovableApiKey,
              [
                { role: 'system', content: SYSTEM_PROMPT },
                { role: 'user', content: buildArticlePrompt(article.title, article.description || '', CATEGORY_DISPLAY[category] || category, article.source_name || 'wire reports') },
              ],
              2200,
              0.75
            );
          } catch (aiErr) {
            console.warn('AI generation failed; skipping article instead of falling back to copied description:', aiErr);
            totalSkipped++;
            continue;
          }

          const finalWc = wordCount(generatedContent);
          if (!generatedContent || finalWc < 450) {
            console.log(`Skipped short generated article (${finalWc} words): ${article.title.substring(0, 50)}`);
            totalSkipped++;
            continue;
          }

          if (generatedContent.toLowerCase().includes('only available in paid plan')) {
            totalSkipped++;
            continue;
          }

          // Anti-replication check: reject if generated text closely mirrors source summary
          if (isTooSimilarToSource(generatedContent, article.description || '')) {
            console.log(`Skipped high-similarity article to prevent replicated content: ${article.title.substring(0, 50)}`);
            totalSkipped++;
            continue;
          }

          // Generate SEO metadata
          try {
            const seoPrompt = `${buildSeoPrompt(article.title, article.description || '', CATEGORY_DISPLAY[category] || category)}\n\nRespond ONLY with a JSON object like: {"seo_title":"...","meta_description":"...","slug":"...","keywords":["...",...],"category":"..."}`;
            const seoText = await callAiCompletion(
              groqApiKey,
              lovableApiKey,
              [{ role: 'user', content: seoPrompt }],
              500,
              0.3
            );
            const jsonMatch = seoText.match(/\{[\s\S]*\}/);
            if (jsonMatch) {
              const seoArgs = JSON.parse(jsonMatch[0]);
              seoTitle = seoArgs.seo_title || seoTitle;
              if (typeof seoArgs.meta_description === 'string' && seoArgs.meta_description.trim().length > 40) {
                metaDescription = seoArgs.meta_description.trim().substring(0, 155);
              }
              slug = cleanSlug(seoArgs.slug || slug);
              keywords = Array.isArray(seoArgs.keywords) && seoArgs.keywords.length > 0 ? seoArgs.keywords : keywords;
              if (seoArgs.category && VALID_CATEGORIES.has(String(seoArgs.category).toLowerCase())) {
                aiCategory = String(seoArgs.category).toLowerCase();
              }
            }
          } catch { /* use defaults */ }

          await new Promise(r => setTimeout(r, 500));

          // Generate FAQ
          try {
            const faqText = await callAiCompletion(
              groqApiKey,
              lovableApiKey,
              [{ role: 'user', content: buildFaqPrompt(article.title, generatedContent, CATEGORY_DISPLAY[category] || category) }],
              900,
              0.5
            );
            const faqMatch = faqText.match(/\{[\s\S]*\}/);
            if (faqMatch) {
              const parsed = JSON.parse(faqMatch[0]);
              if (Array.isArray(parsed.faq)) {
                faq = parsed.faq
                  .filter((f: any) => f && typeof f.question === 'string' && typeof f.answer === 'string')
                  .slice(0, 4);
              }
            }
          } catch (faqErr) {
            console.warn('FAQ generation error:', faqErr);
          }
          await new Promise(r => setTimeout(r, 500));

          const originalExcerpt = buildOriginalExcerpt(generatedContent);
          if (!metaDescription) {
            metaDescription = originalExcerpt.substring(0, 155);
          }

          slug = makeUniqueSlug(slug, existingSlugs);
          existingSlugs.add(slug);

          const correctedCategory = aiCategory
            ?? recategorize(article.title, article.description || '', category);

          const articleRecord = {
            id: article.article_id,
            slug,
            title: article.title,
            excerpt: originalExcerpt,
            content: generatedContent,
            category: CATEGORY_DISPLAY[correctedCategory] || correctedCategory,
            category_slug: correctedCategory,
            published_at: article.pubDate ? new Date(article.pubDate).toISOString() : new Date().toISOString(),
            author: 'VioNews Staff',
            author_role: 'Correspondent',
            image_url: article.image_url || 'https://images.unsplash.com/photo-1495020689067-958852a7765e?w=800&h=600&fit=crop',
            source_name: article.source_name,
            source_url: article.link,
            source_reference: article.title,
            source_excerpt: article.description,
            seo_title: seoTitle,
            meta_description: metaDescription,
            is_published: autoPublish,
            allow_indexing: true,
            keywords,
            faq: faq.length > 0 ? faq : null,
            views: `${Math.floor(Math.random() * 100) + 10}K`,
          };

          if (totalInserted > 0) {
            await new Promise(r => setTimeout(r, 180000));
          }

          const { error: insertError } = await supabase
            .from('articles')
            .upsert(articleRecord, { onConflict: 'id', ignoreDuplicates: false })
            .select();

          if (insertError) {
            console.error(`Insert error:`, insertError.message);
            errors.push(`DB error: ${insertError.message}`);
          } else {
            totalInserted++;
            console.log(`Inserted (${finalWc}w original): ${article.title.substring(0, 60)}...`);
          }
        }

        await new Promise(r => setTimeout(r, 500));
      } catch (catError) {
        console.error(`Error processing ${category}:`, catError);
        errors.push(`Error for ${category}: ${catError instanceof Error ? catError.message : 'Unknown'}`);
      }
    }

    return new Response(
      JSON.stringify({
        success: true,
        message: `Inserted ${totalInserted} original articles, skipped ${totalSkipped}`,
        errors: errors.length > 0 ? errors : undefined
      }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (error) {
    console.error('Error refreshing news:', error);
    return new Response(
      JSON.stringify({ success: false, error: error instanceof Error ? error.message : 'Unknown error' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
