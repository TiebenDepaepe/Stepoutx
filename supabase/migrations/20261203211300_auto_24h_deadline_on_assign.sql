-- Zet automatisch +24 uur bevestigingstermijn (Klokje 1) zodra een nog-niet-bevestigde
-- deelnemer nieuw in een reis wordt ingedeeld, verplaatst naar een andere reis, of
-- teruggezet wordt vanuit geannuleerd.

CREATE OR REPLACE FUNCTION public.auto_set_confirmation_deadline_on_assign()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_old_trip text := '';
  v_new_trip text := trim(coalesce(NEW.toegewezen_reis, ''));
  v_is_newly_assigned boolean := false;
  v_is_unconfirmed boolean := NOT COALESCE(NEW.reis_bevestigd, false) AND COALESCE(NEW.betaald_bedrag, 0) <= 0;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_is_newly_assigned := (v_new_trip <> '');
  ELSE
    v_old_trip := trim(coalesce(OLD.toegewezen_reis, ''));
    v_is_newly_assigned :=
      (v_new_trip <> '' AND v_new_trip <> v_old_trip)
      OR (v_new_trip <> '' AND COALESCE(OLD.geannuleerd, false) = true AND COALESCE(NEW.geannuleerd, false) = false);
  END IF;

  IF v_is_newly_assigned AND v_is_unconfirmed AND NOT COALESCE(NEW.geannuleerd, false) THEN
    IF TG_OP = 'INSERT' THEN
      IF NEW.uiterste_bevestigingsdatum IS NULL THEN
        NEW.uiterste_bevestigingsdatum := date_trunc('minute', now()) + interval '24 hours';
      END IF;
    ELSE
      IF NEW.uiterste_bevestigingsdatum IS NOT DISTINCT FROM OLD.uiterste_bevestigingsdatum
         OR NEW.uiterste_bevestigingsdatum IS NULL
         OR NEW.uiterste_bevestigingsdatum < now() THEN
        NEW.uiterste_bevestigingsdatum := date_trunc('minute', now()) + interval '24 hours';
      END IF;
    END IF;

    IF NEW.betaling_status IS NULL
       OR NEW.betaling_status = ''
       OR NEW.betaling_status = 'Betaaltermijn verstreken'
       OR NEW.betaling_status = 'Geannuleerd' THEN
      NEW.betaling_status := 'Wacht op bevestiging';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_auto_set_confirmation_deadline_on_assign ON public.inschrijvingen;

CREATE TRIGGER trg_auto_set_confirmation_deadline_on_assign
BEFORE INSERT OR UPDATE ON public.inschrijvingen
FOR EACH ROW
EXECUTE FUNCTION public.auto_set_confirmation_deadline_on_assign();
