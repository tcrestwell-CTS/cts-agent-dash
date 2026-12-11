import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { checkRateLimit, getClientIP } from "../_shared/rate-limiter.ts";
import { hasAnyRole } from "../_shared/internal-auth.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

// Toggle between test and production environments
const HB_ENV = Deno.env.get("HOTELBEDS_ENV") || "test"; // "test" or "live"

// mTLS proxy (Cloudflare Worker) — pass-through contract.
// When HOTELBEDS_MTLS_PROXY_URL is set, every HotelBeds call is sent to the
// Worker origin instead of api.hotelbeds.com. The Worker forwards the request
// (method, path, query, body, headers) unchanged and attaches the client cert
// for mTLS. Auth is done with the X-MTLS-Proxy-Token header.
const HB_PROXY_URL = (Deno.env.get("HOTELBEDS_MTLS_PROXY_URL") ?? "").replace(/\/+$/, "");
const HB_PROXY_TOKEN = Deno.env.get("HOTELBEDS_MTLS_PROXY_TOKEN") ?? "";
// Client certificate for direct mTLS from the edge runtime.
// Placeholder values ("nocert"/"nokey") must not count as a certificate — an
// mTLS host with no client cert fails with 401 "Authorization field missing".
const HB_CLIENT_CERT = Deno.env.get("HOTELBEDS_CLIENT_CERT");
const HB_CLIENT_KEY = Deno.env.get("HOTELBEDS_CLIENT_KEY");
const isPem = (v?: string) => !!v && v.includes("-----BEGIN");
const HAS_CERT = isPem(HB_CLIENT_CERT) && isPem(HB_CLIENT_KEY);

// Prefer direct mTLS when real PEM cert/key secrets are available; otherwise use
// the Cloudflare Worker proxy, which holds the registered client certificate and
// forwards to api-mtls[.test].hotelbeds.com based on X-MTLS-Target-Env.
//
// NOTE: the current test credentials are NOT mTLS-registered, so calls through
// the proxy to api-mtls.test.hotelbeds.com will fail with 401 until a test-tier
// mTLS cert is issued or live credentials land. However, the API key itself is
// mTLS-registered for live, so routing through the proxy is the architecturally
// correct state; bypassing to the plain api.test.hotelbeds.com host returns 401
// "You cannot access a non-mTLS endpoint with an apikey for mTLS."
const USE_PROXY = !HAS_CERT && HB_PROXY_URL.length > 0;

if (USE_PROXY && !HB_PROXY_TOKEN) {
  console.warn(
    "[hotelbeds] HOTELBEDS_MTLS_PROXY_URL is set but HOTELBEDS_MTLS_PROXY_TOKEN is empty — Worker will return 403.",
  );
}

// Hotelbeds registers each API key as either mTLS or non-mTLS, and each mode has
// its own hostname. An mTLS key on api[.test].hotelbeds.com returns
// 401 "You cannot access a non-mTLS endpoint with an apikey for mTLS."
const HB_DIRECT_ORIGIN = HAS_CERT
  ? (HB_ENV === "live" ? "https://api-mtls.hotelbeds.com" : "https://api-mtls.test.hotelbeds.com")
  : (HB_ENV === "live" ? "https://api.hotelbeds.com" : "https://api.test.hotelbeds.com");
const HB_ORIGIN = USE_PROXY ? HB_PROXY_URL : HB_DIRECT_ORIGIN;

const HB_BASE = `${HB_ORIGIN}/hotel-api/1.0`;
const HB_CONTENT_BASE = `${HB_ORIGIN}/hotel-content-api/1.0`;
const HB_TRANSFER_BASE = `${HB_ORIGIN}/transfer-api/1.0`;

async function generateSignature(apiKey: string, secret: string): Promise<string> {
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const raw = apiKey + secret + timestamp;
  const encoder = new TextEncoder();
  const data = encoder.encode(raw);
  const buf = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

// Direct mTLS client (used against the api-mtls hosts when the proxy is off).
let mtlsClient: Deno.HttpClient | null = null;
if (!USE_PROXY && HAS_CERT) {
  try {
    mtlsClient = Deno.createHttpClient({
      certChain: HB_CLIENT_CERT,
      privateKey: HB_CLIENT_KEY,
    } as any);
  } catch (e) {
    console.error("Failed to create mTLS client:", e);
  }
}

// Cert 3.x — Recommended Selling Price markup (B2C resale)
const RSP_MARKUP_PCT = parseFloat(Deno.env.get("HOTELBEDS_RSP_MARKUP_PCT") || "18");

// ── Search quota protection (test credentials cap out at ~50 calls/day) ──
const SEARCH_CACHE_TTL_SECONDS = parseInt(
  Deno.env.get("HOTELBEDS_SEARCH_CACHE_TTL_SECONDS") || "1800",
  10,
);
// Test-tier credentials allow ~50 searches/day; raise via secret once live keys are active.
const DAILY_SEARCH_CAP = parseInt(Deno.env.get("HOTELBEDS_DAILY_SEARCH_CAP") || "45", 10);
const SEARCH_RATE_LIMIT_PER_MIN = parseInt(
  Deno.env.get("HOTELBEDS_SEARCH_RATE_LIMIT_PER_MIN") || "6",
  10,
);

function adminClient() {
  return createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );
}

// Stable cache key for an availability search (same criteria → same key)
async function searchCacheKey(body: unknown): Promise<string> {
  const canonical = (v: any): any => {
    if (Array.isArray(v)) return v.map(canonical);
    if (v && typeof v === "object") {
      return Object.keys(v).sort().reduce((acc: any, k) => {
        if (v[k] !== undefined && v[k] !== null) acc[k] = canonical(v[k]);
        return acc;
      }, {});
    }
    return v;
  };
  const raw = `${HB_ENV}|${JSON.stringify(canonical(body))}`;
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function decorateRsp(result: any) {
  const hotels = result?.hotels?.hotels;
  if (!Array.isArray(hotels)) return result;
  const factor = 1 + RSP_MARKUP_PCT / 100;
  for (const h of hotels) {
    for (const room of h?.rooms || []) {
      for (const rate of room?.rates || []) {
        const net = parseFloat(rate?.net ?? "0");
        if (net > 0) {
          rate.rsp = (net * factor).toFixed(2);
          rate.rspMarkupPct = RSP_MARKUP_PCT;
        }
      }
    }
  }
  return result;
}

// ── Currency: HotelBeds contracts quote in EUR for some credentials even when
// USD is requested. Convert everything to USD so agents never see EUR. ──
let fxCache: { rate: number; at: number; base: string } | null = null;

async function usdRate(base: string): Promise<number> {
  if (base === "USD") return 1;
  if (fxCache && fxCache.base === base && Date.now() - fxCache.at < 6 * 60 * 60 * 1000) {
    return fxCache.rate;
  }
  try {
    const res = await fetch(`https://api.frankfurter.app/latest?from=${base}&to=USD`);
    const json = await res.json();
    const rate = Number(json?.rates?.USD);
    if (rate > 0) {
      fxCache = { rate, at: Date.now(), base };
      return rate;
    }
  } catch (e) {
    console.error("FX lookup failed", e);
  }
  // Conservative fallback so pricing never renders in EUR.
  return base === "EUR" ? 1.09 : 1;
}

async function convertToUsd(result: any) {
  const hotels = result?.hotels?.hotels;
  if (!Array.isArray(hotels) || hotels.length === 0) return result;

  const source = String(hotels[0]?.currency || "").toUpperCase();
  if (!source || source === "USD") return result;

  const rate = await usdRate(source);
  if (!(rate > 0) || rate === 1) return result;

  const conv = (v: any) =>
    v === null || v === undefined || v === "" || isNaN(parseFloat(v))
      ? v
      : (parseFloat(v) * rate).toFixed(2);

  for (const h of hotels) {
    h.currency = "USD";
    h.originalCurrency = source;
    h.fxRateToUsd = rate;
    h.minRate = conv(h.minRate);
    h.maxRate = conv(h.maxRate);
    for (const room of h?.rooms || []) {
      for (const r of room?.rates || []) {
        r.net = conv(r.net);
        r.sellingRate = conv(r.sellingRate);
        r.discount = conv(r.discount);
        r.hotelMandatory = r.hotelMandatory;
        for (const cp of r?.cancellationPolicies || []) {
          cp.amount = conv(cp.amount);
        }
        for (const t of r?.taxes?.taxes || []) {
          t.amount = conv(t.amount);
          t.clientAmount = conv(t.clientAmount);
        }
      }
    }
  }
  return result;
}


async function hbFetch(basePath: string, path: string, method: string, body?: any) {
  const apiKey = Deno.env.get("HOTELBEDS_API_KEY");
  const apiSecret = Deno.env.get("HOTELBEDS_API_SECRET");
  if (!apiKey || !apiSecret) {
    throw new Error("HotelBeds API credentials not configured");
  }

  const signature = await generateSignature(apiKey, apiSecret);

  const hbHeaders: Record<string, string> = {
    "Api-key": apiKey,
    "X-Signature": signature,
    Accept: "application/json",
    "Accept-Encoding": "gzip",
    "Content-Type": "application/json",
    // The api-mtls gateway (Tyk) reads the API key from the Authorization header.
    // Required for both direct mTLS calls and calls forwarded by the Worker,
    // since both land on api-mtls[.test].hotelbeds.com.
    ...(HAS_CERT || USE_PROXY ? { Authorization: apiKey } : {}),
    ...(USE_PROXY ? { "X-MTLS-Proxy-Token": HB_PROXY_TOKEN, "X-MTLS-Target-Env": HB_ENV } : {}),
  };

  // Build URL against the active origin (proxy or direct). Paths are identical
  // either way; the Worker forwards /hotel-api/... and /hotel-content-api/...
  // unchanged to api.hotelbeds.com.
  const url = `${basePath}${path}`;
  const options: RequestInit = { method, headers: hbHeaders };
  if (body && method !== "GET") {
    options.body = JSON.stringify(body);
  }

  if (mtlsClient && !USE_PROXY) {
    // @ts-ignore — `client` is a Deno-specific fetch option
    (options as any).client = mtlsClient;
  }

  const response = await fetch(url, options);
  const rawText = await response.text();
  let data: any = null;
  try { data = rawText ? JSON.parse(rawText) : null; } catch { /* non-JSON */ }

  if (!response.ok) {
    console.error("HotelBeds API error", {
      env: HB_ENV,
      proxied: USE_PROXY,
      proxyMtls: response.headers.get("x-proxy-mtls"),
      proxiedBy: response.headers.get("x-proxied-by"),
      status: response.status,
      url,
      body: rawText?.slice(0, 500),
    });
    const detail = data?.error?.message || data?.error || rawText?.slice(0, 200);
    throw new Error(`HotelBeds API error [${response.status}]${detail ? `: ${detail}` : ""}`);
  }

  return data;
}

// Shorthand helpers
const bookingApi = (path: string, method: string, body?: any) =>
  hbFetch(HB_BASE, path, method, body);

const contentApi = (path: string) =>
  hbFetch(HB_CONTENT_BASE, path, "GET");

const transferApi = (path: string) =>
  hbFetch(HB_TRANSFER_BASE, path, "GET");

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  // Auth check
  const authHeader = req.headers.get("Authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  // Internal service callers (e.g. stay.crestwellgetaways.com Next.js backend)
  // authenticate with a shared secret. End-user session tokens fall through to
  // the Supabase auth check below.
  const internalAuth = req.headers.get("X-Internal-Auth");
  const sharedSecret = Deno.env.get("HOTELBEDS_FN_SHARED_SECRET") ?? "";
  const isServiceRole = sharedSecret.length > 0 && internalAuth === sharedSecret;
  let authedUserId: string | null = null;

  if (!isServiceRole) {
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: authHeader } } }
    );
    const { data: { user }, error: userError } = await supabase.auth.getUser();
    if (userError || !user) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    authedUserId = user.id;
  }

  try {
    const { action, ...params } = await req.json();
    const restrictedActions = new Set([
      "book", "get_booking", "cancel", "list_bookings", "reconfirm", "voucher",
    ]);
    if (
      restrictedActions.has(action) &&
      (!authedUserId || !(await hasAnyRole(authedUserId, ["admin", "office_admin"])))
    ) {
      return new Response(JSON.stringify({ error: "Forbidden" }), {
        status: 403,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    let result;

    switch (action) {
      // ── Credential diagnostics (no secrets returned) ─────────
      case "diag": {
        // Admin-only: probes both environments' credential entitlements.
        if (!isServiceRole) {
          const admin = createClient(
            Deno.env.get("SUPABASE_URL")!,
            Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
          );
          const { data: roles } = await admin
            .from("user_roles")
            .select("role")
            .eq("user_id", authedUserId);
          const allowed = (roles ?? []).some((r: { role: string }) =>
            r.role === "admin" || r.role === "office_admin"
          );
          if (!allowed) {
            return new Response(JSON.stringify({ error: "Forbidden" }), {
              status: 403,
              headers: { ...corsHeaders, "Content-Type": "application/json" },
            });
          }
        }
        const apiKey = Deno.env.get("HOTELBEDS_API_KEY") ?? "";
        const apiSecret = Deno.env.get("HOTELBEDS_API_SECRET") ?? "";
        const probe = async (origin: string, opts?: { mtls?: boolean; auth?: boolean }) => {
          try {
            const init: any = {
              headers: {
                "Api-key": apiKey,
                "X-Signature": await generateSignature(apiKey, apiSecret),
                Accept: "application/json",
                ...(opts?.auth ? { Authorization: apiKey } : {}),
              },
            };
            if (opts?.mtls && mtlsClient) init.client = mtlsClient;
            const r = await fetch(
              `${origin}/hotel-content-api/1.0/types/boards?fields=all&language=ENG&from=1&to=1`,
              init,
            );
            const t = await r.text();
            return { status: r.status, body: t.slice(0, 200) };
          } catch (e) {
            return { status: 0, body: e instanceof Error ? e.message : String(e) };
          }
        };
        // Probe an mTLS gateway hotel-api endpoint, optionally without the client cert,
        // so we can tell "cert not accepted" from "cert not presented at all".
        const probeMtlsStatus = async (
          opts: { origin?: string; path?: string; cert?: boolean; extra?: Record<string, string> } = {},
        ) => {
          try {
            const init: any = {
              headers: {
                "Api-key": apiKey,
                "X-Signature": await generateSignature(apiKey, apiSecret),
                Accept: "application/json",
                ...(opts.extra ?? {}),
              },
            };
            if (opts.cert !== false && mtlsClient) init.client = mtlsClient;
            const origin = opts.origin ?? "https://api-mtls.test.hotelbeds.com";
            const path = opts.path ?? "/hotel-api/1.0/status";
            const r = await fetch(`${origin}${path}`, init);
            const t = await r.text();
            return { status: r.status, body: t.slice(0, 160) };
          } catch (e) {
            return { status: 0, body: e instanceof Error ? e.message : String(e) };
          }
        };
        const certShape = (pem?: string) => {
          if (!pem) return null;
          return {
            length: pem.length,
            firstLine: pem.split("\n")[0]?.slice(0, 40) ?? "",
            lastLine: pem.trimEnd().split("\n").slice(-1)[0]?.slice(0, 40) ?? "",
            lineCount: pem.split("\n").length,
            hasLiteralBackslashN: pem.includes("\\n"),
            certBlocks: (pem.match(/BEGIN CERTIFICATE/g) || []).length,
          };
        };
        result = {
          env: HB_ENV,
          usingProxy: USE_PROXY,
          hasCert: HAS_CERT,
          mtlsClientReady: mtlsClient !== null,
          certShape: certShape(HB_CLIENT_CERT),
          keyShape: certShape(HB_CLIENT_KEY),
          activeOrigin: HB_ORIGIN,
          keyFingerprint: apiKey ? `${apiKey.slice(0, 5)}…${apiKey.slice(-5)} (len ${apiKey.length})` : null,
          secretLength: apiSecret.length,
          testEndpointDirect: await probe("https://api.test.hotelbeds.com"),
          liveEndpointDirect: await probe("https://api.hotelbeds.com"),
          testStatusWithCert: await probeMtlsStatus({}),
          testStatusNoCert: await probeMtlsStatus({ cert: false }),
          liveStatusWithCert: await probeMtlsStatus({ origin: "https://api-mtls.hotelbeds.com" }),
          liveStatusNoCert: await probeMtlsStatus({ origin: "https://api-mtls.hotelbeds.com", cert: false }),
          liveHotelsWithCert: await probeMtlsStatus({
            origin: "https://api-mtls.hotelbeds.com",
            path: "/hotel-content-api/1.0/types/boards?fields=all&language=ENG&from=1&to=1",
          }),
        };
        break;
      }

      // ── Availability Search ──────────────────────────────────
      case "search": {
        const body: any = {
          stay: {
            checkIn: params.checkIn,
            checkOut: params.checkOut,
          },
          occupancies: params.occupancies || [{ rooms: 1, adults: 2, children: 0 }],
          // Cert 2.5 — Source Market tag (ISO country code of selling market)
          sourceMarket: params.sourceMarket || "US",
          // Crestwell sells in USD; force response currency so net/selling rates
          // and cancellation amounts are quoted in USD instead of HotelBeds' EUR default.
          currency: "USD",
        };

        if (params.destination) {
          body.destination = { code: params.destination };
        }
        if (params.geolocation) {
          body.geolocation = params.geolocation;
        }
        if (params.hotels) {
          body.hotels = { hotel: params.hotels };
        }
        if (params.filter) {
          body.filter = params.filter;
        }

        // 1) Serve from cache when the exact same criteria were searched recently.
        const admin = adminClient();
        const cacheKey = await searchCacheKey(body);
        const nowIso = new Date().toISOString();
        const { data: cached } = await admin
          .from("hotelbeds_search_cache")
          .select("payload")
          .eq("cache_key", cacheKey)
          .gt("expires_at", nowIso)
          .maybeSingle();

        if (cached?.payload) {
          result = { ...(cached.payload as any), cached: true };
          break;
        }

        // 2) Throttle per caller so one visitor can't drain the quota.
        const ip = getClientIP(req);
        const limited = checkRateLimit(`hb-search:${ip}`, SEARCH_RATE_LIMIT_PER_MIN, 60);
        if (limited) {
          return new Response(
            JSON.stringify({
              fallback: true,
              error: `Too many searches — please wait ${limited.retryAfter}s and try again.`,
              code: "HOTELBEDS_RATE_LIMITED",
            }),
            { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } },
          );
        }

        // 3) Hard-stop before we blow the supplier's daily allowance.
        const { data: usage, error: usageError } = await admin.rpc(
          "hotelbeds_increment_search_usage",
          { _cap: DAILY_SEARCH_CAP },
        );
        if (usageError) {
          console.error("Search usage counter failed", usageError);
        } else if (usage === -1) {
          return new Response(
            JSON.stringify({
              fallback: true,
              error: "Hotel search is temporarily unavailable — daily supplier limit reached. Please try again tomorrow.",
              code: "HOTELBEDS_QUOTA_EXCEEDED",
            }),
            { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } },
          );
        }

        result = await bookingApi("/hotels", "POST", body);
        await convertToUsd(result);
        decorateRsp(result);

        // 4) Cache the fresh result.
        const expiresAt = new Date(Date.now() + SEARCH_CACHE_TTL_SECONDS * 1000).toISOString();
        const { error: cacheError } = await admin
          .from("hotelbeds_search_cache")
          .upsert({ cache_key: cacheKey, payload: result, expires_at: expiresAt }, { onConflict: "cache_key" });
        if (cacheError) console.error("Search cache write failed", cacheError);
        await admin.from("hotelbeds_search_cache").delete().lt("expires_at", nowIso);
        break;
      }

      // ── Transfer Availability Search ───────────────────────
      case "search_transfers": {
        const {
          language = "en",
          fromType, fromCode, toType, toCode,
          outbound, inbound = "",
          adults, children = 0, infants = 0,
        } = params;
        const path = `/availability/${language}/from/${fromType}/${encodeURIComponent(fromCode)}/to/${toType}/${encodeURIComponent(toCode)}/${outbound}/${inbound}/${adults}/${children}/${infants}`;
        result = await transferApi(path);
        break;
      }

      // ── Read cached hotel content via function's service-role client ──
      case "get_cached_hotels": {
        const codes: number[] = (params.codes || []).map((c: any) => Number(c));
        const admin = adminClient();
        const { data, error } = await admin
          .from("hotelbeds_hotels")
          .select("code, description, images, accommodation_type_code, address, phones, facilities, raw")
          .in("code", codes);
        if (error) throw new Error(`Cache lookup failed: ${error.message}`);
        result = { hotels: data ?? [] };
        break;
      }

      // ── Check Rate (pre-booking verification) ────────────────
      case "checkrate": {
        // Cert 2.5 — one rateKey per checkRate request. If multiple are
        // supplied, fan them out and merge the responses.
        const keys: string[] = (params.rooms || []).map((r: any) => r.rateKey);
        if (keys.length <= 1) {
          result = await bookingApi("/checkrates", "POST", {
            rooms: keys.map((k) => ({ rateKey: k })),
          });
        } else {
          const responses = await Promise.all(
            keys.map((k) =>
              bookingApi("/checkrates", "POST", { rooms: [{ rateKey: k }] }),
            ),
          );
          result = { hotel: responses[0]?.hotel, results: responses };
        }
        break;
      }

      // ── Confirm Booking ──────────────────────────────────────
      case "book": {
        const body: any = {
          holder: params.holder,
          rooms: params.rooms,
          clientReference: params.clientReference || "CrestwellTravel",
        };
        if (params.remark) {
          body.remark = params.remark;
        }
        // Cert 3.13 — price tolerance (default 2%)
        body.tolerance = params.tolerance !== undefined ? params.tolerance : 2;
        result = await bookingApi("/bookings", "POST", body);
        break;
      }

      // ── Get Booking Details ──────────────────────────────────
      case "get_booking": {
        result = await bookingApi(`/bookings/${params.bookingId}`, "GET");
        break;
      }

      // ── Cancel Booking ───────────────────────────────────────
      case "cancel": {
        result = await bookingApi(
          `/bookings/${params.bookingId}?cancellationFlag=CANCELLATION`,
          "DELETE"
        );
        break;
      }

      // ── List Bookings (date range) ───────────────────────────
      case "list_bookings": {
        const from = params.from; // YYYY-MM-DD
        const to = params.to;     // YYYY-MM-DD
        const filterType = params.filterType || "CREATION"; // CREATION or CHECKIN
        result = await bookingApi(
          `/bookings?from=${from}&to=${to}&filterType=${filterType}`,
          "GET"
        );
        break;
      }

      // ── Reconfirm Booking ────────────────────────────────────
      case "reconfirm": {
        result = await bookingApi(
          `/bookings/${params.bookingId}?from=${params.from}&to=${params.to}`,
          "GET"
        );
        break;
      }

      // ── Hotel Content / Details ──────────────────────────────
      case "hotel_details": {
        const codes = Array.isArray(params.hotelCodes)
          ? params.hotelCodes.join(",")
          : params.hotelCodes;
        const lang = params.language || "ENG";
        result = await contentApi(`/hotels/${codes}?language=${lang}&useSecondaryLanguage=false`);
        break;
      }

      // ── Hotel Images ─────────────────────────────────────────
      case "hotel_images": {
        const codes = Array.isArray(params.hotelCodes)
          ? params.hotelCodes.join(",")
          : params.hotelCodes;
        result = await contentApi(`/hotels/${codes}/images`);
        break;
      }

      // ── Image Proxy — fetches GIATA images server-side (bypasses CDN IP restriction) ──
      case "image_proxy": {
        const imgPath = params.path as string;
        const size = (params.size as string) || "bigger";
        if (!imgPath || !/^[\w/.]+$/.test(imgPath)) {
          return new Response(JSON.stringify({ error: "Invalid image path" }), {
            status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
        const sizePrefix = size === "standard" ? "" : `${size}/`;
        const imageUrl = `https://photos.hotelbeds.com/giata/${sizePrefix}${imgPath}`;
        const imgRes = await fetch(imageUrl);
        if (!imgRes.ok) {
          return new Response(JSON.stringify({ error: "Image not found" }), {
            status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
        const buf = await imgRes.arrayBuffer();
        const b64 = btoa(String.fromCharCode(...new Uint8Array(buf)));
        const ct = imgRes.headers.get("content-type") || "image/jpeg";
        return new Response(JSON.stringify({ base64: b64, contentType: ct }), {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // ── Destinations List (for mapping) ──────────────────────
      case "destinations": {
        const lang = params.language || "ENG";
        const from = params.from || 1;
        const to = params.to || 100;
        result = await contentApi(`/locations/destinations?language=${lang}&from=${from}&to=${to}`);
        break;
      }

      // ── Voucher / Booking Voucher ────────────────────────────
      case "voucher": {
        // Hotelbeds doesn't have a dedicated voucher endpoint;
        // voucher data comes from booking confirmation response.
        // This action retrieves the booking and formats voucher info.
        const bookingData = await bookingApi(`/bookings/${params.bookingId}`, "GET");
        const bk = bookingData?.booking;
        if (!bk) throw new Error("Booking not found");

        result = {
          voucher: {
            reference: bk.reference,
            clientReference: bk.clientReference,
            status: bk.status,
            holder: bk.holder,
            hotel: {
              code: bk.hotel?.code,
              name: bk.hotel?.name,
              destinationName: bk.hotel?.destinationName,
              checkIn: bk.hotel?.checkIn,
              checkOut: bk.hotel?.checkOut,
              rooms: bk.hotel?.rooms,
            },
            supplier: bk.hotel?.supplier,
            remark: bk.remark,
            creationDate: bk.creationDate,
            totalNet: bk.totalNet,
            currency: bk.currency,
          },
        };
        break;
      }

      default:
        return new Response(
          JSON.stringify({ error: `Unknown action: ${action}` }),
          {
            status: 400,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          }
        );
    }

    return new Response(JSON.stringify({ data: result, env: HB_ENV }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (error: unknown) {
    console.error("HotelBeds function error:", error);
    const errorMessage =
      error instanceof Error ? error.message : "Unknown error";
    const isQuota = /\[403\]/.test(errorMessage) && /quota/i.test(errorMessage);
    const isUpstream = /\[(4\d\d|5\d\d)\]/.test(errorMessage);
    return new Response(JSON.stringify({
      error: errorMessage,
      code: isQuota ? "HOTELBEDS_QUOTA_EXCEEDED" : (isUpstream ? "HOTELBEDS_UPSTREAM_ERROR" : "HOTELBEDS_ERROR"),
      fallback: isQuota || isUpstream,
      data: null,
    }), {
      // Return 200 for upstream/quota so the client SDK doesn't blank-screen.
      status: isQuota || isUpstream ? 200 : 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
