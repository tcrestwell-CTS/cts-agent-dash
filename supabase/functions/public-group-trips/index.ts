// supabase/functions/public-group-trips/index.ts
// Read-only public feed of group trips that an advisor has explicitly chosen to list on
// crestwellgetaways.com (trips.public_listing = true). Returns ONLY marketing-safe fields:
// never client names, bookings, payments, commissions or internal notes.
//   GET                → { trips: [...] } (upcoming, listed, landing + booking flow enabled)
//   GET ?slug=<slug>   → { trip: {...} }  (full landing-page data)

import { createClient } from 'npm:@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const json = (body: unknown, status = 200, cache = 'public, max-age=60, s-maxage=300') =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json', 'Cache-Control': cache },
  });

const admin = () => createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

const APP_URL = 'https://app.crestwelltravels.com';

const TRIP_COLS =
  'id, user_id, share_token, public_slug, public_collection, trip_name, destination, depart_date, return_date, ' +
  'cover_image_url, group_landing_headline, group_landing_description, group_landing_content, ' +
  'ship_name, ship_name_display, depart_port, ports_of_call, taxes_fees_per_person, group_deposit_per_person, ' +
  'final_payment_due, group_included_items, group_terms, currency, group_payment_flow';

const OPTION_COLS =
  'id, category_group, category_name, description, price_per_person, price_period, deposit_amount, capacity, ' +
  'image_url, features, sleeps_min, sleeps_max, inventory, sold_out, badge, sort_order';

function availability(options: any[]): 'available' | 'limited' | 'sold_out' | 'unknown' {
  if (!options.length) return 'unknown';
  if (options.every((o) => o.sold_out)) return 'sold_out';
  const open = options.filter((o) => !o.sold_out);
  if (open.some((o) => o.remaining != null && o.remaining > 0 && o.remaining <= 3)) return 'limited';
  return 'available';
}

async function cabinOptions(supabase: any, tripId: string) {
  const [{ data: options }, { data: usage }] = await Promise.all([
    supabase.from('trip_cabin_options').select(OPTION_COLS).eq('trip_id', tripId).order('sort_order'),
    supabase.rpc('group_cabin_option_usage', { p_trip_id: tripId }),
  ]);
  const taken = new Map<string, number>((usage ?? []).map((u: any) => [u.cabin_option_id, u.rooms_taken]));
  return (options ?? []).map((o: any) => {
    const remaining = o.inventory == null ? null : Math.max(0, o.inventory - (taken.get(o.id) ?? 0));
    return {
      id: o.id,
      category_group: o.category_group,
      category_name: o.category_name,
      description: o.description,
      price_per_person: o.price_per_person == null ? null : Number(o.price_per_person),
      price_period: o.price_period,
      deposit_amount: o.deposit_amount == null ? null : Number(o.deposit_amount),
      image_url: o.image_url,
      features: o.features,
      sleeps_min: o.sleeps_min,
      sleeps_max: o.sleeps_max,
      badge: o.badge,
      remaining,
      sold_out: !!o.sold_out || remaining === 0,
    };
  });
}

function summarize(trip: any, options: any[]) {
  const prices = options.filter((o) => !o.sold_out && o.price_per_person != null).map((o) => o.price_per_person as number);
  return {
    slug: trip.public_slug,
    collection: trip.public_collection,
    name: trip.group_landing_headline || trip.trip_name,
    destination: trip.destination,
    depart_date: trip.depart_date,
    return_date: trip.return_date,
    cover_image_url: trip.cover_image_url,
    from_price: prices.length ? Math.min(...prices) : null,
    deposit_per_person: trip.group_deposit_per_person == null ? null : Number(trip.group_deposit_per_person),
    currency: trip.currency || 'USD',
    availability: availability(options),
  };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });
  if (req.method !== 'GET') return json({ error: 'Method not allowed' }, 405, 'no-store');

  const supabase = admin();
  const slug = new URL(req.url).searchParams.get('slug');

  let q = supabase
    .from('trips')
    .select(TRIP_COLS)
    .eq('trip_type', 'group')
    .eq('public_listing', true)
    .eq('group_landing_enabled', true)
    .eq('booking_flow_enabled', true)
    .not('public_slug', 'is', null)
    .not('share_token', 'is', null);

  if (slug) {
    const { data: tripData } = await q.eq('public_slug', slug).maybeSingle();
    const trip = tripData as any;
    if (!trip) return json({ error: 'Trip not found' }, 404, 'no-store');
    const [options, { data: items }, { data: branding }, { data: advisor }] = await Promise.all([
      cabinOptions(supabase, trip.id),
      // Trip-level itinerary only (not tied to any individual booking); marketing fields only.
      supabase.from('itinerary_items').select('day_number, title, description, sort_order').eq('trip_id', trip.id).is('booking_id', null).order('day_number').order('sort_order'),
      supabase.from('branding_settings').select('agency_name, phone, email_address').eq('user_id', trip.user_id).maybeSingle(),
      supabase.from('profiles').select('full_name, avatar_url, agency_name, clia_number, asta_number').eq('user_id', trip.user_id).maybeSingle(),
    ]);
    const content = trip.group_landing_content && typeof trip.group_landing_content === 'object' ? trip.group_landing_content : {};
    return json({
      trip: {
        ...summarize(trip, options),
        description: trip.group_landing_description,
        ship_name: trip.ship_name_display || trip.ship_name,
        depart_port: trip.depart_port,
        ports_of_call: trip.ports_of_call,
        taxes_fees_per_person: trip.taxes_fees_per_person == null ? null : Number(trip.taxes_fees_per_person),
        final_payment_due: trip.final_payment_due,
        payment_flow: trip.group_payment_flow,
        included: Array.isArray((content as any).inclusions) && (content as any).inclusions.length
          ? (content as any).inclusions
          : Array.isArray(trip.group_included_items) ? trip.group_included_items : [],
        itinerary: (items ?? []).map((i: any) => ({ day: i.day_number, title: i.title, description: i.description })),
        sections: Array.isArray((content as any).additional_sections)
          ? (content as any).additional_sections.map((x: any) => ({ title: x.title, content: x.content })).filter((x: any) => x.title && x.content)
          : [],
        terms: trip.group_terms,
        gallery: Array.isArray((content as any).feature_images) ? (content as any).feature_images : [],
        cabin_options: options,
        host: advisor
          ? { name: advisor.full_name, avatar_url: advisor.avatar_url, agency: advisor.agency_name, asta_number: advisor.asta_number, clia_number: advisor.clia_number }
          : null,
        contact: branding ? { phone: branding.phone, email: branding.email_address } : null,
        booking_url: `${APP_URL}/group/${trip.share_token}/book`,
        details_url: `${APP_URL}/group/${trip.share_token}`,
      },
    });
  }

  const { data: trips } = await q.order('depart_date', { ascending: true });
  const today = new Date().toISOString().slice(0, 10);
  const upcoming = (trips ?? []).filter((t: any) => !t.depart_date || t.depart_date >= today);
  const out = await Promise.all(upcoming.map(async (t: any) => summarize(t, await cabinOptions(supabase, t.id))));
  return json({ trips: out });
});
