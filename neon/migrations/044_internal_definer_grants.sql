REVOKE ALL ON FUNCTION public._bcast_bump(UUID, TEXT, INTEGER) FROM PUBLIC, anonymous, authenticated;

REVOKE ALL ON FUNCTION public.recompute_broadcast_counts(UUID) FROM PUBLIC, anonymous, authenticated;

REVOKE ALL ON FUNCTION public.claim_ai_reply_slot(UUID, INTEGER) FROM PUBLIC, anonymous, authenticated;

REVOKE ALL ON FUNCTION public.record_webhook_failure(UUID, INTEGER) FROM PUBLIC, anonymous, authenticated;

REVOKE ALL ON FUNCTION public.merge_duplicate_contacts() FROM PUBLIC, anonymous, authenticated;

REVOKE ALL ON FUNCTION public.merge_duplicate_conversations() FROM PUBLIC, anonymous, authenticated;
