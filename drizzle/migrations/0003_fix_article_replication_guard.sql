ALTER TABLE public.articles
  ADD COLUMN IF NOT EXISTS source_excerpt text;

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

    IF NEW.source_excerpt IS NOT NULL
       AND length(trim(NEW.source_excerpt)) >= 80
       AND left(trim(NEW.content), 80) = left(trim(NEW.source_excerpt), 80) THEN
      RAISE EXCEPTION 'Cannot publish verbatim external feed copy (content matches source summary prefix)';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;