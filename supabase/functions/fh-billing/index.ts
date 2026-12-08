// Google Play purchase verification for Financial Hub (com.dsolovyo.aifinancialhub).
// Pattern aligned with OBD2 Pro Link's billing function (same Supabase project, fh_ tables).
//
//   POST { action: "status", install_id }
//     -> returns active entitlements (pro, ai_plus) + founder offer availability
//   POST { action: "verify", install_id, product_id, purchase_token, relink? }
//     -> checks purchase with Google Play Developer API, upserts fh_purchases,
//        mirrors active ai_plus into fh_coach_entitlements, returns updated status
//
// Secrets (reused from obd2-telemetry Supabase project):
//   PLAY_SERVICE_ACCOUNT_JSON  service-account JSON with "View financial data" + "Manage orders" in Play Console
//   FH_FOUNDER_END             ISO date the founder lifetime offer ends (default 2027-06-30)
//   FH_FOUNDER_CAP             max founder lifetime buyers (default 1000)
//
// Never trust the client alone: a purchase counts only after Google Play confirms it and
// obfuscatedExternalAccountId matches this install (or relink: true on explicit Restore).
import { createClient } from "npm:@supabase/supabase-js@2";

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false } },
);

const PACKAGE = "com.dsolovyo.aifinancialhub";
const FOUNDER_END = new Date(Deno.env.get("FH_FOUNDER_END") || "2027-06-30T23:59:59-04:00");
const FOUNDER_CAP = Number(Deno.env.get("FH_FOUNDER_CAP") || 1000);

// Launch-first: free core + optional 'ai_addon' to cover AI Coach costs.
// Option A: 'pro' subscription bundles Pro + AI Coach ('pro_ai'); 'founder_lifetime' unlocks Lifetime Pro.
const PRODUCTS: Record<string, { kind: "subs" | "inapp"; entitlement: "pro" | "ai_plus" | "pro_ai" }> = {
  ai_addon: { kind: "subs", entitlement: "ai_plus" },
  pro: { kind: "subs", entitlement: "pro_ai" },
  founder_lifetime: { kind: "inapp", entitlement: "pro" },
};

const ACTIVE_SUB_STATES = new Set([
  "SUBSCRIPTION_STATE_ACTIVE",
  "SUBSCRIPTION_STATE_IN_GRACE_PERIOD",
  "SUBSCRIPTION_STATE_CANCELED",
]);
const ACTIVE_ALL_STATES = new Set([...ACTIVE_SUB_STATES, "PURCHASED"]);

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
};
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

// ---- Google OAuth for the service account (JWT bearer flow, RS256 via WebCrypto) ----
let cachedToken: { token: string; exp: number } | null = null;
let serviceAccountEmail = "";

const b64url = (data: ArrayBuffer | string) => {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data);
  let s = "";
  bytes.forEach((b) => (s += String.fromCharCode(b)));
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

async function googleToken(): Promise<string> {
  if (cachedToken && cachedToken.exp > Date.now() + 60_000) return cachedToken.token;
  const sa = JSON.parse(Deno.env.get("PLAY_SERVICE_ACCOUNT_JSON") || "{}");
  if (!sa.client_email || !sa.private_key) throw new Error("PLAY_SERVICE_ACCOUNT_JSON not set");
  serviceAccountEmail = String(sa.client_email);
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64url(JSON.stringify({
    iss: sa.client_email,
    scope: "https://www.googleapis.com/auth/androidpublisher",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  }));
  const pem = String(sa.private_key).replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${header}.${claims}`));
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${header}.${claims}.${b64url(sig)}`,
    }),
  });
  const j = await r.json();
  if (!j.access_token) throw new Error("google auth failed: " + (j.error_description || j.error || r.status));
  cachedToken = { token: j.access_token, exp: Date.now() + (j.expires_in ?? 3600) * 1000 };
  return cachedToken.token;
}

async function play(path: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const token = await googleToken();
  const r = await fetch(`https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${PACKAGE}/${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}

const googleMessage = (body: Record<string, unknown>) =>
  String((body.error as Record<string, unknown> | undefined)?.message ?? "").slice(0, 200);

async function founderState() {
  const { count } = await supabase.from("fh_purchases").select("purchase_token", { count: "exact", head: true })
    .eq("product_id", "founder_lifetime")
    .eq("state", "PURCHASED");
  const sold = count ?? 0;
  return {
    sold,
    cap: FOUNDER_CAP,
    ends_at: FOUNDER_END.toISOString(),
    available: sold < FOUNDER_CAP && Date.now() < FOUNDER_END.getTime(),
  };
}

async function syncCoachEntitlement(installId: string) {
  const { data } = await supabase.from("fh_purchases")
    .select("product_id, entitlement, state, expires_at, order_id")
    .eq("install_id", installId);
  const now = Date.now();
  const activeAi = (data ?? [])
    .filter((p) =>
      (p.entitlement === "ai_plus" || p.entitlement === "pro_ai") &&
      ACTIVE_SUB_STATES.has(p.state) &&
      (!p.expires_at || new Date(p.expires_at).getTime() > now)
    )
    .sort((a, b) => {
      const ta = a.expires_at ? new Date(a.expires_at).getTime() : Number.MAX_SAFE_INTEGER;
      const tb = b.expires_at ? new Date(b.expires_at).getTime() : Number.MAX_SAFE_INTEGER;
      return tb - ta;
    })[0];

  // Never overwrite a manual tester/family grant with an expired Play check.
  const { data: existing } = await supabase.from("fh_coach_entitlements")
    .select("source").eq("install_id", installId).maybeSingle();

  if (activeAi) {
    if (existing?.source !== "manual") {
      await supabase.from("fh_coach_entitlements").upsert({
        install_id: installId,
        plan: "ai_plus",
        expires_at: activeAi.expires_at,
        source: "play",
        note: activeAi.order_id ?? activeAi.product_id,
      });
    }
  } else if (existing?.source === "play") {
    await supabase.from("fh_coach_entitlements").delete().eq("install_id", installId).eq("source", "play");
  }
}

async function status(installId: string) {
  const [{ data: rows }, { data: ent }, founder] = await Promise.all([
    supabase.from("fh_purchases").select("product_id, entitlement, state, expires_at").eq("install_id", installId),
    supabase.from("fh_coach_entitlements").select("plan, expires_at, source").eq("install_id", installId).maybeSingle(),
    founderState(),
  ]);
  const now = Date.now();
  const active = (rows ?? []).filter((p) =>
    ACTIVE_ALL_STATES.has(p.state) && (!p.expires_at || new Date(p.expires_at).getTime() > now)
  );
  const pro = active.find((p) => p.entitlement === "pro" || p.entitlement === "pro_ai");
  const aiPlay = active.find((p) => p.entitlement === "ai_plus" || p.entitlement === "pro_ai");
  const aiManual = ent && ent.source === "manual" && (!ent.expires_at || new Date(ent.expires_at).getTime() > now);
  return {
    pro: !!pro,
    pro_source: pro ? pro.product_id : null,
    pro_expires_at: pro?.expires_at ?? null,
    ai_plus: !!(aiPlay || aiManual),
    ai_source: aiPlay ? aiPlay.product_id : (aiManual ? "manual" : null),
    ai_expires_at: aiPlay?.expires_at ?? (aiManual ? ent?.expires_at ?? null : null),
    founder,
  };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return reply(405, { error: "POST only" });
  let b: Record<string, unknown> = {};
  try {
    const raw = await req.text();
    if (raw.length > 12000) return reply(413, { error: "too_large" });
    b = JSON.parse(raw);
  } catch {
    return reply(400, { error: "invalid JSON" });
  }

  const installId = String(b.install_id ?? "");
  if (!UUID_RE.test(installId)) return reply(400, { error: "install_id" });

  if (b.action === "status") return reply(200, await status(installId));
  if (b.action !== "verify") return reply(400, { error: "action" });

  const productId = String(b.product_id ?? "");
  const token = String(b.purchase_token ?? "");
  const meta = PRODUCTS[productId];
  if (!meta || token.length < 20 || token.length > 4096) return reply(400, { error: "product or token" });

  let state = "";
  let expiresAt: string | null = null;
  let orderId: string | null = null;
  let accountId = "";
  let raw: Record<string, unknown> = {};

  try {
    if (meta.kind === "subs") {
      const r = await play(`purchases/subscriptionsv2/tokens/${encodeURIComponent(token)}`);
      if (r.status !== 200) {
        return reply(402, { error: "not_valid", detail: r.status, message: googleMessage(r.body), account: serviceAccountEmail });
      }
      raw = r.body;
      state = String(r.body.subscriptionState ?? "");
      orderId = (r.body.latestOrderId as string) ?? null;
      accountId = String((r.body.externalAccountIdentifiers as Record<string, string> | undefined)?.obfuscatedExternalAccountId ?? "");
      const items = (r.body.lineItems as Array<Record<string, unknown>>) ?? [];
      const item = items.find((i) => i.productId === productId) ?? items[0];
      if (!item || item.productId !== productId) return reply(402, { error: "product_mismatch" });
      expiresAt = (item.expiryTime as string) ?? null;
    } else {
      const r = await play(`purchases/products/${productId}/tokens/${encodeURIComponent(token)}`);
      if (r.status !== 200) {
        return reply(402, { error: "not_valid", detail: r.status, message: googleMessage(r.body), account: serviceAccountEmail });
      }
      raw = r.body;
      // purchaseState: 0 purchased, 1 canceled, 2 pending
      state = r.body.purchaseState === 0 ? "PURCHASED" : r.body.purchaseState === 2 ? "PENDING" : "CANCELED";
      orderId = (r.body.orderId as string) ?? null;
      accountId = String(r.body.obfuscatedExternalAccountId ?? "");
    }
  } catch (e) {
    console.error("play verify failed", String(e));
    return reply(503, { error: "verify_unavailable", message: String(e).slice(0, 200) });
  }

  // Purchase must belong to this install (set at checkout). Restores on a new phone pass relink: true.
  if (accountId && accountId !== installId && b.relink !== true) {
    return reply(409, { error: "other_install", account_id: accountId });
  }

  await supabase.from("fh_purchases").upsert({
    purchase_token: token,
    install_id: installId,
    product_id: productId,
    kind: meta.kind,
    entitlement: meta.entitlement,
    state,
    expires_at: expiresAt,
    order_id: orderId,
    verified_at: new Date().toISOString(),
    raw,
  });

  await syncCoachEntitlement(installId);
  return reply(200, await status(installId));
});
