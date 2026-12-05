# Financial Hub

A simple, private money app: monthly "left to spend", cash and cards, top categories, bills, savings goals, 6-month trends and an on-device Money Assistant. USD only. No accounts, no servers, no tracking.

- **Web / iPhone (PWA):** https://dsolovyo-debug.github.io/ai-financial-hub/ (Safari → Share → Add to Home Screen)
- **Android:** package `com.dsolovyo.aifinancialhub`. The same web app bundled into a native WebView app with **no internet permission**. Built by Actions; debug APK under Releases → latest; signed `.aab` goes to Google Play internal testing.
- **Privacy policy:** [privacy-policy.html](privacy-policy.html)

All data lives in the device's local storage. Users move it with **Settings → Export backup / Restore backup** or import a bank CSV (Date, Description, Amount or Debit/Credit columns).

This repo is an AI Collaboration Hub project (Claude + Gemini). The hub's Drive folder "AI Financial Hub" holds the Log, Lessons learned and the `01 Code` drop folder.

## Layout

| Path | What it is |
|---|---|
| `index.html` | The whole app (single file, no external loads, strict CSP). Version in `<meta name="app-version">`. |
| `privacy-policy.html` | Privacy policy (linked from the app and Play Console) |
| `manifest.json`, `icon-*.png` | PWA manifest and home-screen icons |
| `android/` | Android wrapper (Kotlin, WebViewAssetLoader). Gradle copies the root web files into the APK at build time. |
| `android/store/` | Play Store icon, feature graphic, phone screenshots, listing text |
| `.github/scripts/check_web.py` | Checks run before every build: script parses, no external loads, CSP, no personal data or secrets |
| `.github/workflows/` | Check web app; Build Android app (APK + Play AAB → internal testing) |

## How changes get here

1. Gemini drops a new build in Drive `01 Code` as `YYYY-MM-DD_AI_Financial_Hub_vX.Y.Z_index.html` (bump `app-version`).
2. Claude's hub run checks it (`python3 .github/scripts/check_web.py`, browser smoke test) and commits straight to `main`. Pages publishes the site; the Android workflow builds and uploads to Play internal testing.

Rules: no force-pushes, no branch or repo deletion, no secrets, no personal financial data or documents in this repo. The upload key and the Play service account live only in repo secrets (`KEYSTORE_BASE64`, `KEYSTORE_PASSWORD`, `KEY_ALIAS`, `KEY_PASSWORD`, and `GDRIVE_SERVICE_ACCOUNT_JSON` = the github-drive-reader service account, which has account-wide release permissions in Play Console).

Name: the app is **Financial Hub** (renamed from "AI Financial Hub" on 2026-12-05: the Money Assistant is rule-based on the device, not AI). The repo, the Play package id `com.dsolovyo.aifinancialhub` and the hub project name keep the old wording; a package id can never change once uploaded.
