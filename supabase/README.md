# AI Coach & Play Billing backend (Supabase)

The AI Coach (and optional Play Billing verification) are the app's only online features. They share the
Supabase project that OBD2 Pro Link uses (`obd2-telemetry`, ref `clckvuwcxfotwgmcvxfh`, us-west-2),
reusing its `GEMINI_API_KEY` and `PLAY_SERVICE_ACCOUNT_JSON` function secrets. All Financial Hub tables
use an `fh_` prefix.

## Migrations
- `migrations/20261207000000_money_coach.sql`: `fh_coach_usage` (one row per call: install id, plan,
  model, tokens, ok; no question, answer or figures) and `fh_coach_entitlements` (AI add-on / manual
  grants). RLS on, no grants to public roles.
- `migrations/20261208000000_fh_billing.sql`: `fh_purchases` (verified Google Play purchase tokens,
  plan state, expiry, order id). RLS on, service_role only.

## Edge Functions
- `functions/money-coach`: POST `{install_id, ai_consent: "2026-12-07", question, summary}`;
  `{..., quota_only: true}` returns the quota. Cleans the summary to known numeric fields and short
  labels, refuses questions with card/account numbers, SSNs, emails or phone numbers, then asks Gemini.
  Deployed with JWT check off (it validates input itself); the app calls it with the publishable key.
- `functions/fh-billing`: POST `{action: "status", install_id}` or
  `{action: "verify", install_id, product_id, purchase_token, relink?}`. Validates Google Play purchases
  via the Play Developer API (`com.dsolovyo.aifinancialhub`), upserts `fh_purchases`, and mirrors active
  `ai_plus` entitlements (`ai_addon` or `pro` subscription) into `fh_coach_entitlements` (preserving
  manual tester grants). Deployed with JWT check off.

## Play Console SKUs (create before flipping `FH_FLAGS.pro = true`)
| Product ID | Type | Base Plans / Price | Entitlement | Notes |
|---|---|---|---|---|
| `ai_addon` | Subscription | `monthly` (e.g. $1.99/mo) | `ai_plus` | Launch-first optional add-on (20/day, 150/mo AI Coach) |
| `pro` | Subscription | `monthly` ($3.99/mo), `yearly` ($29.99/yr, 14-day trial) | `pro_ai` | Option A bundle (Pro + AI Coach) |
| `founder_lifetime` | One-time | $79.99 (or $49.99 launch promo) | `pro` | Lifetime Offline Pro (cap `FH_FOUNDER_CAP`, ends `FH_FOUNDER_END`) |

## Limits & Secrets
- Free beta: `FH_AI_FREE_PER_DAY` (5) / `FH_AI_FREE_PER_MONTH` (30)
- AI add-on / Pro: `FH_AI_PLUS_PER_DAY` (20) / `FH_AI_PLUS_PER_MONTH` (150)
- Whole-app cap: `FH_AI_GLOBAL_PER_DAY` (15) — **raise this (and move to a dedicated Gemini key) before Closed Testing or public launch** so paying users never hit the shared free-tier cap.
- Model: `FH_GEMINI_MODEL`, else `GEMINI_MODEL`, else `gemini-flash-lite-latest`.
- Play verification: `PLAY_SERVICE_ACCOUNT_JSON` (already set for OBD2; grant the service account **View financial data** and **Manage orders** for `com.dsolovyo.aifinancialhub` in Play Console).

## Manual Grants (Tester / Family)
```sql
insert into fh_coach_entitlements (install_id, source, note)
values ('<uuid>', 'manual', 'tester');
```

## Deploying
1. Apply migration `20261208000000_fh_billing.sql` in Supabase SQL Editor or MCP `apply_migration`.
2. Deploy `fh-billing` with Supabase MCP `deploy_edge_function` (or `supabase functions deploy fh-billing --no-verify-jwt`).
3. Keep repo files and deployed versions identical. `.github/workflows/coach-smoke.yml` probes `money-coach` after each change and weekly.
4. Once Play Console SKUs are active and tested on Internal Testing, flip `FH_FLAGS.pro` to `true` in `index.html` and update `check_web.py`.
