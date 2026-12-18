export const EVENT_PROPOSAL_TYPE = "event_group_v1";

/** Presentation settings stored on the trip; prices and options come from the trip's saved options. */
export interface EventGroupProposalConfig {
  proposal_type: "event_group_v1";
  kicker: string;
  intro: string;
  hotel: { name: string; location: string };
  highlights: string[];
  optionsNoun?: string;
}

export interface EventOption {
  id: string;
  category_name: string;
  category_group?: string | null;
  description?: string | null;
  price_per_person: number;
  deposit_amount?: number | null;
  features?: string[] | null;
  badge?: string | null;
  sleeps_min?: number | null;
  sleeps_max?: number | null;
  sold_out?: boolean | null;
}

export interface EventPackage {
  name: string;
  description: string;
  features: string[];
  badge: string | null;
  options: EventOption[];
}

/** Groups saved options into packages (by bundle name), keeping their saved order. */
export function groupEventPackages(options: EventOption[]): EventPackage[] {
  const packages: EventPackage[] = [];
  for (const o of options) {
    const name = o.category_group?.trim() || o.category_name;
    let pkg = packages.find((p) => p.name === name);
    if (!pkg) {
      pkg = { name, description: o.description || "", features: o.features || [], badge: null, options: [] };
      packages.push(pkg);
    }
    if (o.badge && !pkg.badge) pkg.badge = o.badge;
    pkg.options.push(o);
  }
  return packages;
}

/** Guests in the room for an occupancy choice; at least one. */
export const guestsFor = (o: EventOption) => Math.max(1, Number(o.sleeps_max) || 1);

/** Room total and deposit for one occupancy choice: per-person amounts times guests in the room. */
export function eventSelectionTotals(o: EventOption) {
  const guests = guestsFor(o);
  return {
    guests,
    perPerson: Number(o.price_per_person) || 0,
    roomTotal: (Number(o.price_per_person) || 0) * guests,
    depositTotal: (Number(o.deposit_amount) || 0) * guests,
  };
}
