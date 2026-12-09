#!/usr/bin/env python3
"""Financial Hub web checks (Claude 2026-12-05). Run before every build/deploy.
Fails on: script syntax errors, external script/CDN loads, missing CSP, the v3.0 bugs coming
back (all-time totals as 'this month', hard-coded trends), personal data or secrets."""
import pathlib, re, subprocess, sys, tempfile, json

root = pathlib.Path(__file__).resolve().parents[2]
html = (root / "index.html").read_text(encoding="utf-8")
fails = []
def check(ok, msg):
    print(("ok:   " if ok else "FAIL: ") + msg)
    if not ok: fails.append(msg)

js = "\n".join(re.findall(r"<script>(.*?)</script>", html, re.S))
with tempfile.NamedTemporaryFile("w", suffix=".js", delete=False) as f:
    f.write(js)
r = subprocess.run(["node", "--check", f.name], capture_output=True, text=True)
check(r.returncode == 0, "inline script parses" + ("" if r.returncode == 0 else ": " + r.stderr[:400]))
check(not re.search(r"<script[^>]+src=", html), "no external <script src>")
check(not re.search(r"""src=["']https?://""", html), "no external scripts, images or frames")
COACH = "https://clckvuwcxfotwgmcvxfh.supabase.co"
csp = re.search(r'Content-Security-Policy" content="([^"]+)"', html)
check(csp is not None and re.search(r"connect-src 'self' " + re.escape(COACH) + r";", csp.group(1)) is not None,
      "CSP connect-src allows only the app itself and the AI Coach server")
check(set(re.findall(r"fetch\(([^,)]+)", html)) <= {"COACH_URL", "BILLING_URL"}, "the only fetch() calls are AI Coach and Play Billing")
check("Content-Security-Policy" in html, "Content-Security-Policy present")
check("user-scalable=no" not in html, "pinch-zoom allowed")
check("curMonth()" in html and "monthTrends()" in html, "month-scoped metrics and computed trends")
check("normalizeState" in html, "imported/stored data is normalised")
check(re.search(r'name="app-version" content="\d+\.\d+\.\d+"', html) is not None, "app-version meta present")
check((root / "privacy-policy.html").exists(), "privacy-policy.html exists")
check("APP_VERSION = '" not in html, "Settings/About read the version from the app-version meta (no second hard-coded copy)")
check(re.search(r'name="app-build" content="\d{4}-\d\d-\d\d \d\d:\d\d', html) is not None, "app-build meta (build date + time) present")
check("openAboutModal" in html and 'onclick="openAboutModal()"' in html, "top-left icon opens the About popup")
flags = re.search(r"window\.FH_FLAGS = \{([^}]*)\}", html)
check(flags is not None and "pro: false" in flags.group(1),
      "paid tiers stay off until Play Billing exists (flip pro in FH_FLAGS deliberately)")
check("hasConsent()" in html and "v35GiveConsent" in html, "AI Coach sends nothing before the user agrees")
json.loads((root / "manifest.json").read_text())

pii = re.compile(r"(Dmitry|Solovy|Hamlin|Old Colony|Andrade|Bancolombia|\b\d{3}-\d{2}-\d{4}\b|#\d{10})", re.I)
secret = re.compile(r"(ghp_[A-Za-z0-9]{20,}|github_pat_|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_\-]{30,}|-----BEGIN [A-Z ]*PRIVATE KEY|access-sandbox-|access-production-)")
for p in root.rglob("*"):
    if not p.is_file() or ".git" in p.parts or p.suffix.lower() in {".png", ".jpg", ".jar"} or p.name in ("check_web.py", "AGENTS.md"):
        continue
    t = p.read_text(errors="ignore").replace("dsolovyo-debug", "").replace("com.dsolovyo", "").replace("com/dsolovyo", "")  # repo owner and package id are fine
    if pii.search(t): check(False, f"personal data pattern in {p.relative_to(root)}: {pii.search(t).group(0)}")
    if secret.search(t): check(False, f"secret pattern in {p.relative_to(root)}")
bad = [p for p in root.rglob("*") if p.is_file() and p.suffix.lower() in {".jks", ".keystore", ".p12", ".pem", ".pfx"}]
check(not bad, "no keystores/certificates in the repo")

if fails:
    print(f"\n{len(fails)} check(s) failed."); sys.exit(1)
print("\nAll web checks passed.")
