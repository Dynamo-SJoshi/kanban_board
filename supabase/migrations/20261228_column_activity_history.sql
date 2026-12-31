-- Column activity history trigger for Northstar Board.
-- Automatically logs column create, rename, WIP limit change, and delete events
-- into public.activity_logs with zero extra client round-trips.
--
-- Also compatible with offline-first sync: queued column mutations are logged
-- on the server automatically once uploaded.

CREATE OR REPLACE FUNCTION public.log_column_activity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_board_exists boolean;
  v_card_count integer;
  v_actor uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- Ensure board still exists (guards against race conditions)
    PERFORM 1 FROM public.boards WHERE id = NEW.board_id FOR KEY SHARE;
    v_board_exists := FOUND;

    IF v_board_exists THEN
      v_actor := COALESCE(auth.uid(), NEW.owner_id);
      INSERT INTO public.activity_logs (board_id, user_id, card_title, action, details)
      VALUES (
        NEW.board_id,
        v_actor,
        NEW.title,
        'column_created',
        jsonb_build_object('entity', 'column')
      );
    END IF;
    RETURN NEW;

  ELSIF TG_OP = 'UPDATE' THEN
    -- Skip noisy position-only updates
    IF NEW.title IS DISTINCT FROM OLD.title THEN
      v_actor := COALESCE(auth.uid(), NEW.owner_id);
      INSERT INTO public.activity_logs (board_id, user_id, card_title, action, details)
      VALUES (
        NEW.board_id,
        v_actor,
        NEW.title,
        'column_renamed',
        jsonb_build_object(
          'entity', 'column',
          'from_title', OLD.title,
          'to_title', NEW.title
        )
      );
    END IF;

    IF NEW.wip_limit IS DISTINCT FROM OLD.wip_limit THEN
      v_actor := COALESCE(auth.uid(), NEW.owner_id);
      INSERT INTO public.activity_logs (board_id, user_id, card_title, action, details)
      VALUES (
        NEW.board_id,
        v_actor,
        NEW.title,
        'column_wip_updated',
        jsonb_build_object(
          'entity', 'column',
          'from_wip', OLD.wip_limit,
          'to_wip', NEW.wip_limit
        )
      );
    END IF;
    RETURN NEW;

  ELSIF TG_OP = 'DELETE' THEN
    -- Skip logging when an entire board is cascading out of existence.
    -- Avoid FOR KEY SHARE here so child->parent locks never invert cascade order.
    PERFORM 1 FROM public.boards WHERE id = OLD.board_id;
    v_board_exists := FOUND;

    IF v_board_exists THEN
      SELECT count(*)::integer
        INTO v_card_count
        FROM public.cards
       WHERE column_id = OLD.id;

      v_actor := COALESCE(auth.uid(), OLD.owner_id);
      INSERT INTO public.activity_logs (board_id, user_id, card_title, action, details)
      VALUES (
        OLD.board_id,
        v_actor,
        OLD.title,
        'column_deleted',
        jsonb_build_object(
          'entity', 'column',
          'card_count', COALESCE(v_card_count, 0)
        )
      );
    END IF;
    RETURN OLD;
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.log_column_activity() FROM PUBLIC, anon, authenticated;

-- Use separate triggers so DELETE counts child cards BEFORE ON DELETE CASCADE removes them.
DROP TRIGGER IF EXISTS trg_columns_log_insert_update ON public.columns;
CREATE TRIGGER trg_columns_log_insert_update
  AFTER INSERT OR UPDATE ON public.columns
  FOR EACH ROW
  EXECUTE FUNCTION public.log_column_activity();

DROP TRIGGER IF EXISTS trg_columns_log_delete ON public.columns;
CREATE TRIGGER trg_columns_log_delete
  BEFORE DELETE ON public.columns
  FOR EACH ROW
  EXECUTE FUNCTION public.log_column_activity();
