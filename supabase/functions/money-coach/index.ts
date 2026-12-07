// Financial Hub "AI Coach": answers a money question using an anonymized monthly summary the app
// sends with it (totals, category totals, balances; no transactions, merchants or account details).
// The Gemini API key stays here as a function secret (GEMINI_API_KEY), never in the app.
// Pattern copied from OBD2 Pro Link's ask-ai function (same Supabase project, own fh_ tables).
//
// Limits (overridable with function secrets):
//   free beta  FH_AI_FREE_PER_DAY (5)  and FH_AI_FREE_PER_MONTH (30)
//   AI add-on  FH_AI_PLUS_PER_DAY (20) and FH_AI_PLUS_PER_MONTH (150)   (Play Billing later)
//   whole app  FH_AI_GLOBAL_PER_DAY (15): keeps the shared Gemini key inside its free-tier quota.
// Privacy: questions, answers and figures are not stored; only a usage row (install id, plan, tokens).
import { createClient } from "npm:@supabase/supabase-js@2";

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false } },
);
const env = (k: string, d: number) => {
  const v = Number(Deno.env.get(k));
  return Number.isFinite(v) && v > 0 ? v : d;
};
const GEMINI_API_KEY = Deno.env.get("GEMINI_API_KEY") ?? "";
const MODEL = Deno.env.get("FH_GEMINI_MODEL") || Deno.env.get("GEMINI_MODEL") || "gemini-flash-lite-latest";
const LIMITS = {
  free: { day: env("FH_AI_FREE_PER_DAY", 5), month: env("FH_AI_FREE_PER_MONTH", 30) },
  ai_plus: { day: env("FH_AI_PLUS_PER_DAY", 20), month: env("FH_AI_PLUS_PER_MONTH", 150) },
};
const GLOBAL_PER_DAY = env("FH_AI_GLOBAL_PER_DAY", 15);
const MAX_QUESTION = 400;
const CONSENT_VERSION = "2026-12-07";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
};
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// SSNs, card/account-like digit runs, emails and phone numbers never go to Google.
const SENSITIVE_RE = /\b\d{3}-\d{2}-\d{4}\b|\b(?:\d[ -]?){9,19}\b|[\w.+-]+@[\w-]+\.[\w.]+|\(?\b\d{3}\)?[ .-]\d{3}[ .-]\d{4}\b/;
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const SYSTEM = `You are the AI Coach inside Financial Hub, a private personal budgeting app.
You receive the user's question plus an anonymized summary of their current month: income, spending,
budget limits, spending by category, cash, credit card balance, monthly bills and savings goals (all USD).
There are no transactions, merchant names or account details.

Rules:
- Use the numbers in the summary. Say plainly when the summary can't answer the question. Never invent figures.
- Be practical and encouraging: one direct answer first, then at most 4 short bullet points with concrete
  dollar amounts where useful. Under about 180 words. Plain English, no jargon.
- Budgeting, spending, saving, bills, debt payoff order and emergency funds are in scope.
- Do not recommend specific stocks, funds, crypto, insurance, lenders or other products, and don't give
  tax or legal advice; say a licensed professional can help with those. Don't promise outcomes.
- If something looks like hardship (spending far above income, high card debt), be kind, suggest free
  nonprofit credit counseling (for example NFCC.org) and avoid judgment.
- If the question isn't about personal money, say briefly that you can only help with budgeting questions.`;

// Keep only the expected shape: numbers, and short labels for category / goal names.
function num(v: unknown) { const n = Number(v); return Number.isFinite(n) ? Math.round(n) : undefined; }
function label(v: unknown) {
  const s = String(v ?? "").replace(/[\r\n\t]+/g, " ").trim().slice(0, 40);
  return s && !SENSITIVE_RE.test(s) ? s : "Other";
}
function cleanSummary(raw: unknown) {
  const s = (raw && typeof raw === "object") ? raw as Record<string, unknown> : {};
  const out: Record<string, unknown> = {};
  for (const k of ["monthlyIncomeUsd", "monthlySpentUsd", "monthlyBudgetUsd", "savingsRatePct", "cashOnHandUsd",
    "creditCardDebtUsd", "recurringBillsMonthlyUsd", "dayOfMonth", "daysInMonth", "lastMonthSpentUsd", "lastMonthIncomeUsd"]) {
    const n = num(s[k]); if (n !== undefined) out[k] = n;
  }
  const month = String(s.month ?? ""); if (/^\d{4}-\d{2}$/.test(month)) out.month = month;
  const cats: Record<string, number> = {};
  const rawCats = (s.spendingByCategoryUsd && typeof s.spendingByCategoryUsd === "object") ? s.spendingByCategoryUsd as Record<string, unknown> : {};
  Object.entries(rawCats).slice(0, 25).forEach(([k, v]) => { const n = num(v); if (n !== undefined) cats[label(k)] = (cats[label(k)] ?? 0) + n; });
  out.spendingByCategoryUsd = cats;
  const lim: Record<string, number> = {};
  const rawLim = (s.categoryLimitsUsd && typeof s.categoryLimitsUsd === "object") ? s.categoryLimitsUsd as Record<string, unknown> : {};
  Object.entries(rawLim).slice(0, 25).forEach(([k, v]) => { const n = num(v); if (n !== undefined) lim[label(k)] = n; });
  if (Object.keys(lim).length) out.categoryLimitsUsd = lim;
  if (Array.isArray(s.savingsGoals)) {
    out.savingsGoals = s.savingsGoals.slice(0, 10).map((g) => {
      const o = (g && typeof g === "object") ? g as Record<string, unknown> : {};
      return { name: label(o.name), savedUsd: num(o.savedUsd) ?? 0, targetUsd: num(o.targetUsd) ?? 0 };
    });
  }
  return out;
}

async function countSince(installId: string | null, sinceIso: string): Promise<number> {
  let q = supabase.from("fh_coach_usage").select("id", { count: "exact", head: true }).gte("created_at", sinceIso);
  if (installId) q = q.eq("install_id", installId).eq("ok", true);
  const { count } = await q;
  return count ?? 0;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return reply(405, { error: "POST only" });
  let body: Record<string, unknown> = {};
  try {
    const raw = await req.text();
    if (raw.length > 12000) return reply(413, { error: "too_large" });
    body = JSON.parse(raw);
  } catch { return reply(400, { error: "invalid JSON" }); }

  const installId = String(body.install_id ?? "");
  if (!UUID_RE.test(installId)) return reply(400, { error: "install_id" });
  if (body.ai_consent !== CONSENT_VERSION) return reply(403, { error: "consent_required", consent_version: CONSENT_VERSION });

  const { data: ent } = await supabase.from("fh_coach_entitlements")
    .select("plan, expires_at").eq("install_id", installId).maybeSingle();
  const plan = ent && (!ent.expires_at || new Date(ent.expires_at) > new Date()) ? "ai_plus" : "free";
  const lim = LIMITS[plan];
  const now = new Date();
  const dayStart = new Date(now.getTime() - 24 * 3600_000).toISOString();
  const monthStart = new Date(now.getTime() - 30 * 24 * 3600_000).toISOString();
  const [usedDay, usedMonth] = await Promise.all([countSince(installId, dayStart), countSince(installId, monthStart)]);
  const quota = { plan, day_limit: lim.day, month_limit: lim.month, used_day: usedDay, used_month: usedMonth };

  if (body.quota_only === true) return reply(200, { quota });
  if (usedDay >= lim.day) return reply(429, { error: "daily_limit", quota });
  if (usedMonth >= lim.month) return reply(429, { error: "monthly_limit", quota });

  const question = String(body.question ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_QUESTION);
  if (question.length < 3) return reply(400, { error: "question", quota });
  if (SENSITIVE_RE.test(question)) {
    return reply(400, { error: "sensitive", message: "Please leave out account or card numbers, SSNs, emails and phone numbers.", quota });
  }

  const globalSince = new Date(now.getTime() - 24 * 3600_000).toISOString();
  if ((await countSince(null, globalSince)) >= GLOBAL_PER_DAY) {
    return reply(503, { error: "busy", message: "The AI Coach has reached today's limit. Try again tomorrow.", quota });
  }
  if (!GEMINI_API_KEY) return reply(503, { error: "not_configured", quota });

  const summary = cleanSummary(body.summary);
  const prompt = `Anonymized monthly summary (JSON):\n${JSON.stringify(summary)}\n\nUser question: ${question}`;
  let answer = "";
  let tokensIn: number | null = null;
  let tokensOut: number | null = null;
  let ok = false;
  try {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": GEMINI_API_KEY },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM }] },
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.4, maxOutputTokens: 600 },
      }),
    });
    const j = await r.json();
    tokensIn = j?.usageMetadata?.promptTokenCount ?? null;
    tokensOut = j?.usageMetadata?.candidatesTokenCount ?? null;
    answer = (j?.candidates?.[0]?.content?.parts ?? []).map((p: { text?: string }) => p.text ?? "").join("").trim();
    ok = r.ok && answer.length > 0;
    if (r.status === 429) {
      await supabase.from("fh_coach_usage").insert({ install_id: installId, plan, model: MODEL, ok: false });
      return reply(503, { error: "busy", message: "The AI Coach is busy right now. Try again in a minute.", quota });
    }
    if (!ok) console.error("gemini error", r.status, String(j?.error?.status ?? j?.candidates?.[0]?.finishReason ?? "").slice(0, 120));
  } catch (e) {
    console.error("gemini fetch failed", String(e).slice(0, 200));
  }

  await supabase.from("fh_coach_usage").insert({ install_id: installId, plan, model: MODEL, tokens_in: tokensIn, tokens_out: tokensOut, ok });
  if (!ok) return reply(502, { error: "ai_failed", message: "The AI Coach couldn't answer. Try again.", quota });
  quota.used_day += 1;
  quota.used_month += 1;
  return reply(200, { answer, model: MODEL, quota });
});
