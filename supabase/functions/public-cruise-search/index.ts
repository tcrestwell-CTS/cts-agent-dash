// supabase/functions/public-cruise-search/index.ts
// Filter-based (no AI) public cruise search for crestwellgetaways.com/cruises.
// Calls the CruiseFeed REST API directly with the visitor's filters.
// Called only by the website's /api/cruise-search proxy (x-agent-secret), never by browsers.
// Secrets: AGENT_SECRET, CRUISEFEED_API_KEY
// CruiseFeed bills per RESULT returned, so: small per-query limits, 24h cache, proxy rate limit.

import { createClient } from 'npm:@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-agent-secret',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

const CRUISEFEED_BASE = 'https://api.cruisefeed.io/v1';
const CACHE_TTL_MS = 24 * 3600 * 1000;
const MAX_RETURNED = 24;

// Same line universe as triton-cruise-search / cruisefeed-cruise (names match CruiseFeed exactly).
const CTS_LINES = [
  'Royal Caribbean', 'Carnival Cruise Line', 'Norwegian Cruise Line', 'Disney Cruise Line', 'MSC Cruises',
  'Princess Cruises', 'Celebrity Cruises', 'Holland America Line', 'Virgin Voyages', 'Explora Journeys',
];
// Destination dropdown value -> CruiseFeed region filter (same vocabulary Triton uses).
const REGIONS: Record<string, string> = {
  'Caribbean': 'Caribbean', 'Bahamas': 'Bahamas', 'Alaska': 'Alaska', 'Mediterranean': 'Mediterranean',
  'Europe': 'Europe', 'Northern Europe': 'Northern Europe', 'Scandinavia': 'Scandinavia', 'Bermuda': 'Bermuda',
  'Hawaii': 'Hawaii', 'Asia': 'Asia', 'Pacific': 'Pacific', 'South America': 'South America',
  'Central America': 'Central America', 'Middle East': 'Middle East', 'Atlantic': 'Atlantic',
};

async function feedGet(params: Record<string, string>) {
  const key = Deno.env.get('CRUISEFEED_API_KEY');
  if (!key) throw new Error('CRUISEFEED_API_KEY missing');
  const res = await fetch(`${CRUISEFEED_BASE}/cruises?${new URLSearchParams(params)}`, {
    headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`cruisefeed ${res.status}`);
  return await res.json();
}
const feedGetRetry = async (p: Record<string, string>) => {
  try { return await feedGet(p); } catch { await new Promise((r) => setTimeout(r, 600)); return await feedGet(p); }
};

const admin = () => createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

async function readCache(key: string) {
  try {
    const { data } = await admin().from('cruisefeed_search_cache').select('payload, created_at').eq('cache_key', key).maybeSingle();
    if (data && Date.now() - new Date(data.created_at).getTime() <= CACHE_TTL_MS) return data.payload;
  } catch { /* cache is best-effort */ }
  return null;
}
async function writeCache(key: string, payload: unknown, count: number) {
  try {
    await admin().from('cruisefeed_search_cache').upsert({ cache_key: key, payload: payload as any, result_count: count }, { onConflict: 'cache_key' });
  } catch { /* best-effort */ }
}

const isoDay = (d: Date) => d.toISOString().slice(0, 10);

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  if (req.headers.get('x-agent-secret') !== Deno.env.get('AGENT_SECRET')) return json({ error: 'Unauthorized' }, 401);

  const body = await req.json().catch(() => ({}));
  const regionName = typeof body.destination === 'string' && body.destination ? body.destination : null;
  const line = typeof body.cruise_line === 'string' && body.cruise_line ? body.cruise_line : null;
  const port = typeof body.port === 'string' ? body.port.replace(/[\x00-\x1F]/g, '').trim().slice(0, 80) : '';
  const month = typeof body.month === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(body.month) ? body.month : null;
  const nMin = Number.isInteger(body.nights_min) && body.nights_min >= 0 && body.nights_min <= 365 ? body.nights_min : null;
  const nMax = Number.isInteger(body.nights_max) && body.nights_max >= 0 && body.nights_max <= 365 ? body.nights_max : null;

  if (regionName && !REGIONS[regionName]) return json({ error: 'Unsupported destination' }, 400);
  if (line && !CTS_LINES.includes(line)) return json({ error: 'Unsupported cruise line' }, 400);
  if (!regionName && !line && !port && !month && nMin == null && nMax == null) return json({ error: 'Choose at least one filter' }, 400);

  // Date window: chosen month (never in the past), otherwise tomorrow -> +2 years.
  const tomorrow = isoDay(new Date(Date.now() + 24 * 3600 * 1000));
  let from = tomorrow;
  let to = isoDay(new Date(Date.now() + 2 * 365 * 24 * 3600 * 1000));
  if (month) {
    const [y, m] = month.split('-').map(Number);
    const start = isoDay(new Date(Date.UTC(y, m - 1, 1)));
    const end = isoDay(new Date(Date.UTC(y, m, 0)));
    from = start < tomorrow ? tomorrow : start;
    to = end;
    if (to < from) return json({ sailings: [], total: 0, cached: false });
  }

  const lines = line ? [line] : CTS_LINES;
  // Fewer results per line when searching every line keeps per-result billing low.
  const perLine = line ? 24 : port ? 12 : 6;

  const cacheKey = JSON.stringify({ k: 'pub', regionName, line, port: port.toLowerCase(), from, to, nMin, nMax, v: 1 });
  const cached = await readCache(cacheKey);
  if (cached) return json({ ...cached, cached: true });

  const base: Record<string, string> = {
    limit: String(perLine), dedupe: 'true', currency: 'USD', sort: 'price', departure_from: from, departure_to: to,
  };
  if (nMin != null) base.min_nights = String(nMin);
  if (nMax != null) base.max_nights = String(nMax);
  if (regionName) base.region = REGIONS[regionName];

  const settled: PromiseSettledResult<any>[] = [];
  for (let i = 0; i < lines.length; i += 3) {
    settled.push(...await Promise.allSettled(lines.slice(i, i + 3).map((l) => feedGetRetry({ ...base, cruise_line: l }))));
  }
  if (settled.every((s) => s.status === 'rejected')) {
    console.error('public-cruise-search: all CruiseFeed queries failed', (settled[0] as PromiseRejectedResult).reason);
    return json({ error: 'search unavailable' }, 502);
  }

  const portKey = port.split(',')[0].trim().toLowerCase();
  const seen = new Set<string>();
  let sailings: any[] = [];
  for (const s of settled) {
    if (s.status !== 'fulfilled') continue;
    for (const c of s.value?.items ?? []) {
      const id = c.sailing_id ?? c.id;
      if (!id || seen.has(id) || c.sold_out) continue;
      seen.add(id);
      if (portKey && !String(c.embark_port ?? '').toLowerCase().includes(portKey)) continue;
      const stops = Array.from(new Set((Array.isArray(c.itinerary) ? c.itinerary : [])
        .filter((d: any) => !d.is_sea_day && d.port).map((d: any) => String(d.port)))).slice(0, 8);
      sailings.push({
        id: String(id),
        line: c.cruise_line ?? '',
        ship: c.ship_name ?? '',
        name: c.name || c.title || null,
        region: c.region ?? null,
        embark_date: typeof c.departure_date === 'string' ? c.departure_date.slice(0, 10) : null,
        nights: typeof c.nights === 'number' ? c.nights : null,
        embark_port: c.embark_port ?? null,
        price_from: typeof c.price_amount === 'number' ? c.price_amount : null,
        ports: stops,
        image_url: c.image_url || c.image || null,
      });
    }
  }
  sailings.sort((a, b) => (a.price_from ?? Infinity) - (b.price_from ?? Infinity));
  sailings = sailings.slice(0, MAX_RETURNED);

  const payload = { sailings, total: sailings.length };
  await writeCache(cacheKey, payload, sailings.length);
  return json({ ...payload, cached: false });
});
