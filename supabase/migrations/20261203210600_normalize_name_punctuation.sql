-- Maak naamvergelijking volledig ongevoelig voor rechte/kromme apostrofs (' vs ’),
-- streepjes (-), accenten (é/ë) en spaties (bv. "Nina D’Hondt" vs "Nina D'Hondt" / "Nina Dhondt",
-- "Du-tre Merel" vs "Merel Dutre").

CREATE OR REPLACE FUNCTION public.normalize_plottwist_name(raw_name text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT regexp_replace(
    translate(
      lower(trim(coalesce(raw_name, ''))),
      'áàäâãåéèëêíìïîóòöôõúùüûñçýÿ',
      'aaaaaaeeeeiiiiooooouuuuncyy'
    ),
    '[^a-z0-9]+',
    '',
    'g'
  );
$$;
