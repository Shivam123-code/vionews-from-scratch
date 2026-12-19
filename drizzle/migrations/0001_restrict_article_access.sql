DROP POLICY IF EXISTS "Articles are publicly readable" ON public.articles;
DROP POLICY IF EXISTS "Admins can manage articles" ON public.articles;
DROP POLICY IF EXISTS "Service role can manage articles" ON public.articles;

CREATE POLICY "Published articles are publicly readable"
ON public.articles
FOR SELECT
TO anon
USING (is_published IS TRUE);

CREATE POLICY "Published articles and admins can read articles"
ON public.articles
FOR SELECT
TO authenticated
USING (
  is_published IS TRUE
  OR (select public.is_admin((select auth.uid())))
);

CREATE POLICY "Admins can insert articles"
ON public.articles
FOR INSERT
TO authenticated
WITH CHECK ((select public.is_admin((select auth.uid()))));

CREATE POLICY "Admins can update articles"
ON public.articles
FOR UPDATE
TO authenticated
USING ((select public.is_admin((select auth.uid()))))
WITH CHECK ((select public.is_admin((select auth.uid()))));

CREATE POLICY "Admins can delete articles"
ON public.articles
FOR DELETE
TO authenticated
USING ((select public.is_admin((select auth.uid()))));

CREATE POLICY "Service role can manage articles"
ON public.articles
FOR ALL
TO service_role
USING (true)
WITH CHECK (true);