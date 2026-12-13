# Neon migration notes

This branch keeps the upstream Supabase migrations under `supabase/migrations` as the source reference and applies Neon-adapted versions from `neon/migrations`.

## Active backend

- Neon project: `shazii-crm`
- Database: `neondb`
- Branch: `main`
- Neon Auth: Managed Better Auth
- Neon Data API: enabled for `public`
- PostgreSQL RLS: enabled on all 38 public tables at the initial migration checkpoint
- Neon Object Storage buckets: `avatars` (private), `flow-media` (public read), `chat-media` (public read), and `crm-uploads` (private)

## Media storage

- `media_objects` stores account-scoped media as base64 in Neon Postgres for the initial demo. Upload/delete operations go through authenticated server routes; public chat/flow media URLs are HMAC-signed. The 16 MB limit is enforced server-side.
- Neon Object Storage buckets are provisioned as a future migration target; no S3 credentials are needed for the current database-backed media adapter.

## Compatibility decisions

1. User IDs remain UUIDs. The app profile table stores `user_id` without a foreign key to the managed `neon_auth.user` table because Neon owns that schema and restricts direct FK references. Neon Auth JWT identity is read through `auth.uid()`.
2. `neon/migrations/061_neon_auth_bootstrap.sql` adds `bootstrap_account()`. The signed-in user can create their own first CRM account/profile; repeated calls return the existing account.
3. Supabase Storage policies and `storage.objects` SQL are not copied. Media buckets are provisioned in Neon Object Storage; application uploads must use server-generated S3 presigned URLs and account-scoped object keys.
4. Supabase Realtime publication statements are not copied. Inbox messages/statuses, presence, unread counters, and browser notifications now use Neon Data API polling (5–15 second intervals); Neon Realtime can be added later to reduce latency.
5. Supabase `service_role` grants are not copied because Neon Data API does not provide that role. Internal definer RPCs are revoked from public/authenticated Data API roles; privileged webhook/engine operations must use a server-only direct PostgreSQL connection or explicitly scoped server RPCs.
6. The old Supabase migration directory is retained as upstream reference. Do not run it against Neon.

## Current database checkpoint

- 37 public tables
- RLS enabled on all 38 public tables
- 165 public functions
- Neon Auth and Data API are active

This is a migration checkpoint, not a claim that the complete app is deployed. Finish the remaining server-admin, remaining server-admin, media, and realtime tests, then run the full build and end-to-end auth/webhook tests before deployment.
