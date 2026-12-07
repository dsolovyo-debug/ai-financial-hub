-- Financial Hub AI Coach (Claude 2026-12-07). Lives in the shared Supabase project
-- (obd2-telemetry, ref clckvuwcxfotwgmcvxfh) next to OBD2's tables, with its own fh_ prefix.
-- Keyed only by the app's random install id. Questions, answers and money figures are NOT stored:
-- one row per call with counts and token usage, so per-install limits and costs can be enforced.
create table public.fh_coach_usage (
  id          bigserial primary key,
  install_id  uuid not null,
  created_at  timestamptz not null default now(),
  plan        text not null,            -- 'free' or 'ai_plus' at the time of the call
  model       text,
  tokens_in   integer,
  tokens_out  integer,
  ok          boolean not null default false
);
create index on public.fh_coach_usage (install_id, created_at desc);
create index on public.fh_coach_usage (created_at desc);

-- Paid AI add-on (future Play Billing) or manual grants (family / testers).
create table public.fh_coach_entitlements (
  install_id  uuid primary key,
  plan        text not null default 'ai_plus' check (plan in ('ai_plus')),
  expires_at  timestamptz,              -- null = no expiry (manual grant)
  source      text,                     -- 'manual', 'play'
  note        text,
  created_at  timestamptz not null default now()
);

alter table public.fh_coach_usage        enable row level security;
alter table public.fh_coach_entitlements enable row level security;
grant select, insert, update, delete on public.fh_coach_usage, public.fh_coach_entitlements to service_role;
grant usage, select on all sequences in schema public to service_role;
revoke all on public.fh_coach_usage, public.fh_coach_entitlements from anon, authenticated;
