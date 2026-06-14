-- Enable Row Level Security on every public table (Supabase advisor:
-- "RLS Disabled in Public", Critical).
--
-- Why this is safe for this app: the Worker reaches Postgres via Hyperdrive
-- using the table-owner role, and table owners BYPASS RLS — RLS is enforced
-- only for non-owner roles such as PostgREST's `anon` / `authenticated`. The
-- offline Node CLIs (db:migrate, index:corpus, seed:register, …) connect with
-- that same owner role. So enabling RLS changes no code path in this project.
--
-- What it fixes: these tables live in `public`, which Supabase exposes through
-- the auto-generated Data (REST) API. With RLS disabled, the `anon` /
-- `authenticated` roles could reach them through that API. This app has no
-- Supabase-auth users and never uses the Data API, so the correct posture is
-- RLS ENABLED WITH NO POLICY = deny-all to the Data API, while the owner
-- connection keeps full access. Do NOT add `auth.uid()` policies — there are no
-- end-user rows to scope; a policy would only widen the surface this closes.
--
-- Idempotent: ENABLE ROW LEVEL SECURITY is a no-op when already enabled, and the
-- runner records this file in schema_migrations so it applies exactly once.

ALTER TABLE chunks             ENABLE ROW LEVEL SECURITY;
ALTER TABLE embeddings         ENABLE ROW LEVEL SECURITY;
ALTER TABLE register_artifacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE register_rows      ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_records      ENABLE ROW LEVEL SECURITY;
ALTER TABLE schema_migrations  ENABLE ROW LEVEL SECURITY;
