-- Human-required notifications for AI handoffs.
-- Each workspace owner/admin/agent receives one alert; the notification
-- stream is deduplicated per user and conversation.

ALTER TABLE public.notifications
  DROP CONSTRAINT IF EXISTS notifications_type_check;

ALTER TABLE public.notifications
  ADD CONSTRAINT notifications_type_check
  CHECK (type IN ('conversation_assigned', 'human_required'));

CREATE UNIQUE INDEX IF NOT EXISTS notifications_human_required_dedupe_idx
  ON public.notifications (account_id, user_id, conversation_id, type)
  WHERE type = 'human_required' AND conversation_id IS NOT NULL;

-- The AI pause/assignment is one UPDATE. Suppress only its ordinary
-- assignment notification; later manual assignments still notify normally.
-- Keep the account-membership guard from migration 055 intact.
CREATE OR REPLACE FUNCTION public.notify_conversation_assigned()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_contact_name TEXT;
  v_actor_name TEXT;
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.ai_autoreply_disabled IS TRUE
     AND NEW.ai_handoff_summary IS DISTINCT FROM OLD.ai_handoff_summary THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.assigned_agent_id IS NULL THEN
      RETURN NEW;
    END IF;
  ELSE
    IF NEW.assigned_agent_id IS NULL
       OR NEW.assigned_agent_id IS NOT DISTINCT FROM OLD.assigned_agent_id THEN
      RETURN NEW;
    END IF;
  END IF;

  IF auth.uid() IS NOT NULL AND auth.uid() = NEW.assigned_agent_id THEN
    RETURN NEW;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM profiles
    WHERE user_id = NEW.assigned_agent_id
      AND account_id = NEW.account_id
  ) THEN
    RETURN NEW;
  END IF;

  SELECT COALESCE(NULLIF(name, ''), phone) INTO v_contact_name
  FROM contacts WHERE id = NEW.contact_id;

  IF auth.uid() IS NOT NULL THEN
    SELECT full_name INTO v_actor_name
    FROM profiles WHERE user_id = auth.uid();
  END IF;

  INSERT INTO notifications (
    account_id, user_id, type, conversation_id, contact_id,
    actor_user_id, title, body
  ) VALUES (
    NEW.account_id,
    NEW.assigned_agent_id,
    'conversation_assigned',
    NEW.id,
    NEW.contact_id,
    auth.uid(),
    'New conversation assigned',
    COALESCE(v_actor_name, 'Someone') || ' assigned you a conversation with '
      || COALESCE(v_contact_name, 'a contact')
  );

  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'Failed to create assignment notification for conversation %: %', NEW.id, SQLERRM;
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.notify_conversation_assigned() OWNER TO postgres;

CREATE OR REPLACE FUNCTION public.notify_ai_handoff(
  p_conversation_id UUID,
  p_account_id UUID,
  p_summary TEXT
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_contact_id UUID;
  v_inserted INTEGER;
BEGIN
  SELECT contact_id
    INTO v_contact_id
    FROM public.conversations
   WHERE id = p_conversation_id
     AND account_id = p_account_id
     AND ai_autoreply_disabled IS TRUE
     AND ai_handoff_summary IS NOT NULL;

  IF NOT FOUND THEN
    RETURN 0;
  END IF;

  INSERT INTO public.notifications (
    account_id, user_id, type, conversation_id, contact_id,
    actor_user_id, title, body
  )
  SELECT
    p_account_id,
    p.user_id,
    'human_required',
    p_conversation_id,
    v_contact_id,
    NULL,
    'Human assistance required',
    COALESCE(NULLIF(p_summary, ''), 'The AI assistant needs a human to take over.')
  FROM public.profiles p
  WHERE p.account_id = p_account_id
    AND p.account_role::text IN ('owner', 'admin', 'agent')
  ON CONFLICT (account_id, user_id, conversation_id, type)
    WHERE type = 'human_required' AND conversation_id IS NOT NULL
  DO NOTHING;

  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  RETURN v_inserted;
END;
$$;

ALTER FUNCTION public.notify_ai_handoff(UUID, UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.notify_ai_handoff(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notify_ai_handoff(UUID, UUID, TEXT) TO service_role;
