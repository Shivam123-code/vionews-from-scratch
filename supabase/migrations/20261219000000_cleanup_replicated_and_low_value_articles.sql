-- Clean up existing replicated, thin, or placeholder articles by unpublishing them
-- (preserving 410 Gone responses at the edge instead of hard-deleting URLs)
-- and install a database trigger that permanently blocks future replicated publishes.

UPDATE public.articles
SET
  is_published = false,
  allow_indexing = false
WHERE is_published = true
  AND (
    content IS NULL
    OR length(trim(content)) < 1500
    OR content ILIKE '%available in paid plan%'
    OR allow_indexing = false
    OR coalesce(source_name, '') ILIKE '%dev community%'
    OR coalesce(source_name, '') ILIKE '%slashdot%'
    OR coalesce(source_name, '') ILIKE '%thedailywtf%'
    OR coalesce(source_url, '') ILIKE '%dev.to%'
    OR coalesce(source_url, '') ILIKE '%medium.com%'
    OR coalesce(source_url, '') ILIKE '%substack.com%'
    OR coalesce(source_url, '') ILIKE '%reddit.com%'
    OR (
      source_url IS NOT NULL
      AND length(trim(source_url)) > 0
      AND excerpt IS NOT NULL
      AND length(trim(excerpt)) >= 80
      AND left(trim(content), 80) = left(trim(excerpt), 80)
    )
  );

CREATE OR REPLACE FUNCTION public.enforce_original_published_article()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF COALESCE(NEW.is_published, false) = true THEN
    IF NEW.content IS NULL OR length(trim(NEW.content)) < 1500 THEN
      RAISE EXCEPTION 'Cannot publish thin article (content must be at least 1500 characters)';
    END IF;

    IF NEW.content ILIKE '%available in paid plan%' THEN
      RAISE EXCEPTION 'Cannot publish paywall placeholder article';
    END IF;

    IF coalesce(NEW.source_name, '') ILIKE '%dev community%'
       OR coalesce(NEW.source_name, '') ILIKE '%slashdot%'
       OR coalesce(NEW.source_name, '') ILIKE '%thedailywtf%'
       OR coalesce(NEW.source_url, '') ILIKE '%dev.to%'
       OR coalesce(NEW.source_url, '') ILIKE '%medium.com%'
       OR coalesce(NEW.source_url, '') ILIKE '%substack.com%'
       OR coalesce(NEW.source_url, '') ILIKE '%reddit.com%' THEN
      RAISE EXCEPTION 'Blocked non-news or personal blog source: %', coalesce(NEW.source_name, NEW.source_url);
    END IF;

    IF NEW.source_url IS NOT NULL
       AND length(trim(NEW.source_url)) > 0
       AND NEW.excerpt IS NOT NULL
       AND length(trim(NEW.excerpt)) >= 80
       AND left(trim(NEW.content), 80) = left(trim(NEW.excerpt), 80) THEN
      RAISE EXCEPTION 'Cannot publish verbatim external feed copy (content matches excerpt prefix)';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_original_published_article ON public.articles;

CREATE TRIGGER trg_enforce_original_published_article
  BEFORE INSERT OR UPDATE ON public.articles
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_original_published_article();
