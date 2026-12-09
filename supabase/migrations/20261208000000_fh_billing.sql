-- Financial Hub Google Play Billing purchases (Gemini 2026-12-08, mirroring OBD2 Pro Link).
-- Lives in the shared Supabase project (obd2-telemetry, ref clckvuwcxfotwgmcvxfh) with fh_ prefix.
-- Paid features unlocked only after server-side verification with the Play Developer API:
--   ai_addon         (subs: monthly)           -> entitlement 'ai_plus' (AI Coach 20/day, 150/mo)
--   pro              (subs: monthly, yearly)   -> entitlement 'pro_ai'  (Option A: Pro + AI Coach)
--   founder_lifetime (inapp)                   -> entitlement 'pro'     (Lifetime Offline Pro)
create table public.fh_purchases (
  purchase_token text primary key,
  install_id     uuid not null,
  product_id     text not null,
  kind           text not null check (kind in ('subs', 'inapp')),
  entitlement    text not null check (entitlement in ('pro', 'ai_plus', 'pro_ai')),
  state          text not null,                 -- e.g. SUBSCRIPTION_STATE_ACTIVE, PURCHASED, EXPIRED
  expires_at     timestamptz,                   -- null for one-time lifetime
  order_id       text,
  verified_at    timestamptz not null default now(),
  raw            jsonb not null default '{}'::jsonb
);
create index on public.fh_purchases (install_id);
create index on public.fh_purchases (product_id);

alter table public.fh_purchases enable row level security;
grant select, insert, update, delete on public.fh_purchases to service_role;
revoke all on public.fh_purchases from anon, authenticated;
