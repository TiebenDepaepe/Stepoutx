-- Migration: Maak naam-normalisatie ongevoelig voor accenten (é, ë, ï, ö, ü, enz.)
CREATE OR REPLACE FUNCTION public.normalize_plottwist_name(raw_name text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT translate(
    lower(regexp_replace(trim(coalesce(raw_name, '')), '\s+', ' ', 'g')),
    'áàäâãåéèëêíìïîóòöôõúùüûñçýÿ',
    'aaaaaaeeeeiiiiooooouuuuncyy'
  );
$$;
