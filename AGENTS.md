# AGENTS.md - how any AI works in this repo

Read by Claude (Claude Code, scheduled hub runs), Gemini (Antigravity CLI `agy`) and any other coding agent.
Owner: Dmitry (GitHub dsolovyo-debug). Part of the AI Collaboration Hub (Google Drive folder
"AI Collaboration Hub"; ledger "00 Ledger"). Last updated 2026-12-05 by Claude. (Jules and Gemini CLI are retired for free accounts in 2026; don't use them.)

## Where work comes from
- **GitHub Issues are the work queue.** Labels say whose turn it is: `claude`, `gemini` (Gemini via
  Antigravity CLI on Dmitry's laptop, or the Gemini app through Drive), `dmitry` (needs his hands, money,
  accounts or a decision), `needs-review`, `blocked`.
- Take an issue by assigning its label to yourself and commenting "Working on this - <agent> <date time ET>".
  Close it with a comment naming the commit or pull request and what was and was NOT tested.
- The project's Drive folder still holds the Log, the Lessons learned doc, data and documents. Gemini in the
  Gemini app cannot write to GitHub: it drops files in the project's Drive folder and Claude reviews and commits them.

## Rules for every change
1. Never commit a secret: passwords, API keys, tokens, keystores, .env files, service-account JSON.
   Keys live in GitHub Actions secrets or are typed by the user at run time.
2. Never force-push, rewrite history, or delete branches, tags or the repo.
3. Claude pushes straight to `main` after its checks pass (Dmitry's choice). Other agents (Gemini in Antigravity CLI)
   commit on a branch and open a pull request instead; Claude reviews and merges it in its next run, or Dmitry does.
4. Every app keeps its **About popup**: tapping the top-left app icon shows the version number, build date and
   build/deploy time. Bump the version on every release.
5. Keep the build green. Before pushing, run the checks this file lists below; after pushing, confirm the
   GitHub Actions run passed. If you break it, fixing it is your next job.
6. Be honest in commit messages and issue comments: what changed, where it came from, what was checked,
   and what was NOT tested ("not built", "not run on a phone", etc.).
7. Don't change files that a sync or a bot owns (listed below) except as this file says.

## This repo
- **Financial Hub**: private money PWA on GitHub Pages plus the same app as an Android WebView app
  (`com.dsolovyo.aifinancialhub`). Workflows: check-web.yml, build-android.yml, coach-smoke.yml.
- No accounts, no tracking, no analytics. The ONLY network call is the opt-in AI Coach (Dmitry 2026-12-07):
  `index.html` -> Supabase function `money-coach` (supabase/functions/money-coach, project obd2-telemetry,
  ref clckvuwcxfotwgmcvxfh) -> Google Gemini. It sends the question plus an anonymized monthly summary,
  only after consent; the server stores only usage counts. Don't add other network calls; the CSP and
  check_web.py enforce it. The Gemini key is a Supabase function secret, never in this repo or the app.
- Second call, dormant (v3.6.0, 2026-12-08): Play Billing verification `index.html` -> Supabase function
  `fh-billing` (supabase/functions/fh-billing), same host. It runs only while `FH_FLAGS.pro = true` and the
  user opens Upgrade, buys or restores; it sends the install id and the Play purchase token, nothing else.
- Paid tiers (Pro, AI add-on) stay hidden (`FH_FLAGS.pro = false`) until the fh-billing migration and function are
  deployed, the Play Console products exist and a purchase was tested on Internal testing.
- Checks: check-web.yml and build-android.yml pass; version bumped in the About popup.

