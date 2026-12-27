-- Cross-session idempotent early completion tracking for Northstar Board.
-- Stores ONLY (user_id, card_id) — NO foreign key to cards and NO card details,
-- so deleting a card preserves the lifetime count and keeps zero task data.

CREATE TABLE IF NOT EXISTS public.early_completion_events (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  card_id uuid NOT NULL,
  PRIMARY KEY (user_id, card_id)
);

-- Enable RLS with no direct client policies: only the SECURITY DEFINER RPC below writes here.
ALTER TABLE public.early_completion_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.early_completion_events FROM PUBLIC, anon, authenticated;

-- Ensure user_stats exists with a safe default (matches existing setup).
CREATE TABLE IF NOT EXISTS public.user_stats (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  early_completions_count integer NOT NULL DEFAULT 0
);

ALTER TABLE public.user_stats ENABLE ROW LEVEL SECURITY;

-- Clients may read only their own stats; mutations happen exclusively via the RPC below.
REVOKE ALL ON TABLE public.user_stats FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.user_stats TO authenticated;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'user_stats'
      AND policyname = 'Users can read own stats'
  ) THEN
    CREATE POLICY "Users can read own stats"
      ON public.user_stats
      FOR SELECT
      USING (auth.uid() = user_id);
  END IF;
END $$;

-- Atomic, server-verified, idempotent RPC.
-- Returns the authoritative early_completions_count for the caller.
-- search_path is pinned to '' (empty) with pg_temp excluded so callers cannot shadow functions/tables.
CREATE OR REPLACE FUNCTION public.record_early_completion(p_card_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_card record;
  v_parsed jsonb;
  v_progress text := '';
  v_due_text text;
  v_due_date date;
  v_is_done boolean := false;
  v_inserted integer := 0;
  v_count integer := 0;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  -- Confirm the card exists and belongs to the signed-in user.
  SELECT id, due, description, classification
    INTO v_card
    FROM public.cards
   WHERE id = p_card_id
     AND owner_id = v_user_id;

  IF NOT FOUND THEN
    SELECT COALESCE(early_completions_count, 0) INTO v_count
      FROM public.user_stats
     WHERE user_id = v_user_id;
    RETURN COALESCE(v_count, 0);
  END IF;

  -- Safely parse JSON metadata stored in description (if present).
  IF v_card.description IS NOT NULL AND pg_catalog.left(v_card.description, 1) = '{' THEN
    BEGIN
      v_parsed := v_card.description::jsonb;
      v_progress := pg_catalog.btrim(COALESCE(v_parsed->>'progress', ''));
      v_due_text := NULLIF(pg_catalog.btrim(COALESCE(v_parsed->>'due', '')), '');
    EXCEPTION WHEN others THEN
      v_parsed := NULL;
    END;
  END IF;

  v_is_done := (pg_catalog.btrim(COALESCE(v_card.classification, '')) = 'Done' OR v_progress = 'Done');

  IF v_card.due IS NOT NULL AND pg_catalog.btrim(v_card.due::text) <> '' THEN
    BEGIN
      v_due_date := (pg_catalog.left(pg_catalog.btrim(v_card.due::text), 10))::date;
    EXCEPTION WHEN others THEN
      v_due_date := NULL;
    END;
  ELSIF v_due_text IS NOT NULL THEN
    BEGIN
      v_due_date := (pg_catalog.left(v_due_text, 10))::date;
    EXCEPTION WHEN others THEN
      v_due_date := NULL;
    END;
  END IF;

  -- Only count when genuinely Done and completed on/before due date.
  -- Using (UTC date - 1 day) avoids rejecting on-time completions in UTC-negative
  -- timezones (e.g. Americas UTC-5 to UTC-12), while granting ~29.5h grace in IST (UTC+5:30).
  IF v_is_done AND v_due_date IS NOT NULL AND v_due_date >= ((pg_catalog.now() AT TIME ZONE 'UTC')::date - 1) THEN
    INSERT INTO public.early_completion_events (user_id, card_id)
    VALUES (v_user_id, p_card_id)
    ON CONFLICT (user_id, card_id) DO NOTHING;

    GET DIAGNOSTICS v_inserted = ROW_COUNT;

    IF v_inserted = 1 THEN
      INSERT INTO public.user_stats (user_id, early_completions_count)
      VALUES (v_user_id, 1)
      ON CONFLICT (user_id)
      DO UPDATE SET early_completions_count = public.user_stats.early_completions_count + 1;
    END IF;
  END IF;

  SELECT COALESCE(early_completions_count, 0) INTO v_count
    FROM public.user_stats
   WHERE user_id = v_user_id;

  RETURN COALESCE(v_count, 0);
END;
$$;

REVOKE ALL ON FUNCTION public.record_early_completion(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_early_completion(uuid) TO authenticated;

-- IMPORTANT: Do NOT run the REVOKE below until ALL clients (deployed v1 web, v2 web,
-- and v2 mobile) are updated and deployed to call record_early_completion(p_card_id):
-- REVOKE ALL ON FUNCTION public.increment_early_completions() FROM PUBLIC, anon, authenticated;
