# AI Coach backend (Supabase)

The AI Coach is the app's only online feature. It shares the Supabase project that OBD2 Pro Link uses
(`obd2-telemetry`, ref `clckvuwcxfotwgmcvxfh`, us-west-2) and the same `GEMINI_API_KEY` function secret.
Its tables use an `fh_` prefix.

- `migrations/20261207000000_money_coach.sql`: `fh_coach_usage` (one row per call: install id, plan,
  model, tokens, ok; no question, answer or figures) and `fh_coach_entitlements` (AI add-on / manual
  grants). RLS on, no grants to public roles.
- `functions/money-coach`: POST `{install_id, ai_consent: "2026-12-07", question, summary}`;
  `{..., quota_only: true}` returns the quota. Cleans the summary to known numeric fields and short
  labels, refuses questions with card/account numbers, SSNs, emails or phone numbers, then asks Gemini.
  Deployed with JWT check off (it validates input itself); the app calls it with the publishable key.

Limits (function secrets, defaults): free beta `FH_AI_FREE_PER_DAY` 5 / `FH_AI_FREE_PER_MONTH` 30;
AI add-on `FH_AI_PLUS_PER_DAY` 20 / `FH_AI_PLUS_PER_MONTH` 150; whole app `FH_AI_GLOBAL_PER_DAY` 15
(the Gemini key's free tier is shared with OBD2's ask-ai). Model: `FH_GEMINI_MODEL`, else `GEMINI_MODEL`,
else `gemini-flash-lite-latest`.

Grant the add-on by hand (tester / family):
`insert into fh_coach_entitlements (install_id, source, note) values ('<uuid>', 'manual', 'tester');`

Deploying: Supabase MCP `deploy_edge_function` (or `supabase functions deploy money-coach --no-verify-jwt`).
Keep the repo file and the deployed version identical. `.github/workflows/coach-smoke.yml` probes the
live function after each change and weekly.

Later: Play Billing for the AI add-on (copy OBD2's `billing` function + `BillingManager.kt`), and a
separate Supabase project / Gemini key once the apps move to the LLC.
