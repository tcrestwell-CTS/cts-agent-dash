// Travel Club announcement: Virginia Wine Expo Weekend (campaign key below).
// Pure helpers only (no network, no database) so the rules are unit-tested.

export const CAMPAIGN_KEY = "wine-expo-2027-announcement";
/** Fixed id so every run, and the existing unsubscribe link, resolve to the same campaign row. */
export const CAMPAIGN_ID = "7c1f0b5e-2d6a-4c3b-9a54-0e2027a50305";
export const SUBJECT = "First notice: Virginia Wine Expo Weekend in Richmond, March 5-7";
// Same sender and reply-to as the Travel Club welcome email.
export const FROM_NAME = "Tim Crestwell";
export const FROM_EMAIL = "send@crestwellgetaways.com";
export const FROM_DOMAIN = "crestwellgetaways.com";
export const REPLY_TO = "info@crestwellgetaways.com";

export const TEXT_TEMPLATE = `Hi {{first_name}},

As a Travel Club member, you hear about new trips first. Here's one we just put together.

Virginia Wine Expo Weekend in Richmond
Friday, March 5 - Sunday, March 7, 2027

Two nights at Linden Row Inn, built around the Virginia Wine Expo:
- Friday night: SMOKED!, a whiskey, wine and global smoked cuisine experience at the Dewey Gottwald Center (VIP/Early ticket holders get in one hour early).
- Saturday: the Walk-Around Grand Tasting at Main Street Station, with hundreds of wines from Virginia, France, island regions and New York, plus Virginia spirits and ciders.

Choose the ticket level that fits you: General Weekend, VIP Weekend, or VIP Weekend Max, which adds a Saturday morning masterclass. Rooms are for two sharing, with single-traveler pricing available.

Packages from {{price}} per person, sharing. A {{deposit}} per person deposit holds your spot.

See the details and reserve: {{trip_link}}

Questions, or want us to help with flights? Just reply to this email.

Tim Crestwell
Crestwell Travel Services - 888.508.6893

--
You're receiving this because you joined the Crestwell Travel Club at crestwellgetaways.com. To stop receiving emails, just reply with "unsubscribe", or use this link: {{unsubscribe_url}}
Questions? info@crestwellgetaways.com
`;

export type SendParams = { price?: string | null; deposit?: string | null; trip_link?: string | null };
export type MergeVars = { first_name: string; price: string; deposit: string; trip_link: string; unsubscribe_url: string };

export type Member = {
  id: string;
  email: string | null;
  first_name: string | null;
  marketing_consent: boolean | null;
  status: string | null;
};

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
/** Recipient states that mean "this campaign already reached, or must not reach, this address". */
export const FINAL_RECIPIENT_STATUSES = new Set([
  "sent", "delivered", "opened", "clicked", "bounced", "complained", "suppressed", "unsubscribed",
]);

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));
}

export function firstNameOrThere(firstName: string | null | undefined): string {
  return (firstName ?? "").trim() || "there";
}

/** A real send is refused while any of these is missing, a leftover placeholder, or (link) not https. */
export function sendParamProblems(params: SendParams): string[] {
  const problems: string[] = [];
  for (const key of ["price", "deposit", "trip_link"] as const) {
    const value = typeof params[key] === "string" ? params[key]!.trim() : "";
    if (!value) { problems.push(`${key} is missing`); continue; }
    if (/[\[\]]/.test(value)) problems.push(`${key} still contains square brackets`);
    if (/[{}]/.test(value)) problems.push(`${key} still contains a merge placeholder`);
  }
  const link = typeof params.trip_link === "string" ? params.trip_link.trim() : "";
  if (link && !/[\[\]{}]/.test(link)) {
    let ok = false;
    try { ok = new URL(link).protocol === "https:"; } catch { ok = false; }
    if (!ok) problems.push("trip_link must be a full https:// address");
  }
  return problems;
}

export function mergeVarsFor(member: Pick<Member, "first_name">, params: SendParams, unsubscribeUrl: string): MergeVars {
  const keep = (value: string | null | undefined, field: string) => (typeof value === "string" && value.trim()) ? value.trim() : `{{${field}}}`;
  return {
    first_name: firstNameOrThere(member.first_name),
    price: keep(params.price, "price"),
    deposit: keep(params.deposit, "deposit"),
    trip_link: keep(params.trip_link, "trip_link"),
    unsubscribe_url: unsubscribeUrl,
  };
}

export function renderText(vars: MergeVars): string {
  return TEXT_TEMPLATE.replace(/\{\{\s*(\w+)\s*\}\}/g, (match, key) => (vars as Record<string, string>)[key] ?? match);
}

export function renderHtml(vars: MergeVars): string {
  const NAVY = "#0d1b2a", GOLD = "#c9a84c", INK = "#1f2937", MUTED = "#6b7280", LINE = "#e8e4d8";
  const font = "-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif";
  const v = {
    first_name: escapeHtml(vars.first_name),
    price: escapeHtml(vars.price),
    deposit: escapeHtml(vars.deposit),
    trip_link: escapeHtml(vars.trip_link),
    unsubscribe_url: escapeHtml(vars.unsubscribe_url),
  };
  const p = (html: string) => `<p style="margin:16px 0 0;font-size:16px;line-height:1.65;color:${INK};">${html}</p>`;
  const item = (title: string, body: string) => `
            <tr><td style="padding:14px 0;border-top:1px solid ${LINE};font-family:${font};">
              <div style="font-size:15px;font-weight:600;color:${NAVY};line-height:1.3;">${title}</div>
              <div style="font-size:14px;color:${MUTED};line-height:1.55;padding-top:3px;">${body}</div>
            </td></tr>`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<title>${escapeHtml(SUBJECT)}</title>
</head>
<body style="margin:0;padding:0;background:#f4f2ec;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">Two nights at Linden Row Inn, built around the Virginia Wine Expo. Travel Club members hear first.&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f2ec;">
    <tr><td align="center" style="padding:28px 14px;">
      <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:#ffffff;">
        <tr><td style="background:${NAVY};padding:22px 32px;font-family:Georgia,'Times New Roman',serif;">
          <span style="color:${GOLD};font-size:20px;letter-spacing:0.04em;">Crestwell</span>
          <span style="color:#ffffff;font-size:11px;letter-spacing:0.24em;text-transform:uppercase;padding-left:10px;opacity:0.75;">Travel Club</span>
        </td></tr>
        <tr><td style="height:3px;line-height:3px;font-size:0;background:${GOLD};">&nbsp;</td></tr>

        <tr><td style="padding:36px 32px 8px;font-family:${font};">
          ${p(`Hi ${v.first_name},`).replace("margin:16px 0 0", "margin:0")}
          ${p("As a Travel Club member, you hear about new trips first. Here's one we just put together.")}
          <h1 style="margin:28px 0 0;font-family:Georgia,'Times New Roman',serif;font-weight:400;font-size:28px;line-height:1.2;color:${NAVY};">Virginia Wine Expo Weekend in Richmond</h1>
          <div style="margin:8px 0 0;font-size:13px;letter-spacing:0.08em;text-transform:uppercase;color:${GOLD};font-weight:600;">Friday, March 5 - Sunday, March 7, 2027</div>
          ${p("Two nights at Linden Row Inn, built around the Virginia Wine Expo:")}
        </td></tr>

        <tr><td style="padding:16px 32px 4px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
            ${item("Friday night: SMOKED!", "A whiskey, wine and global smoked cuisine experience at the Dewey Gottwald Center (VIP/Early ticket holders get in one hour early).")}
            ${item("Saturday: the Walk-Around Grand Tasting", "At Main Street Station, with hundreds of wines from Virginia, France, island regions and New York, plus Virginia spirits and ciders.")}
            <tr><td style="border-top:1px solid ${LINE};font-size:0;line-height:0;height:1px;">&nbsp;</td></tr>
          </table>
        </td></tr>

        <tr><td style="padding:4px 32px 8px;font-family:${font};">
          ${p("Choose the ticket level that fits you: General Weekend, VIP Weekend, or VIP Weekend Max, which adds a Saturday morning masterclass. Rooms are for two sharing, with single-traveler pricing available.")}
          ${p(`Packages from <strong style="color:${NAVY};">${v.price}</strong> per person, sharing. A <strong style="color:${NAVY};">${v.deposit}</strong> per person deposit holds your spot.`)}
        </td></tr>

        <tr><td align="left" style="padding:20px 32px 8px;">
          <table role="presentation" cellpadding="0" cellspacing="0"><tr>
            <td style="background:${NAVY};border-radius:2px;">
              <a href="${v.trip_link}" style="display:inline-block;padding:14px 28px;font-family:${font};font-size:14px;font-weight:600;letter-spacing:0.04em;color:#ffffff;text-decoration:none;">See the details and reserve &rarr;</a>
            </td>
          </tr></table>
        </td></tr>

        <tr><td style="padding:16px 32px 36px;font-family:${font};font-size:15px;line-height:1.65;color:${INK};">
          Questions, or want us to help with flights? Just reply to this email.
          <p style="margin:24px 0 0;">Tim Crestwell<br><span style="color:${MUTED};">Crestwell Travel Services &middot; 888.508.6893</span></p>
        </td></tr>

        <tr><td style="background:#faf8f3;padding:20px 32px;font-family:${font};font-size:12px;line-height:1.6;color:${MUTED};">
          You're receiving this because you joined the Crestwell Travel Club at crestwellgetaways.com. To stop receiving emails, just reply with &ldquo;unsubscribe&rdquo;, or <a href="${v.unsubscribe_url}" style="color:${MUTED};text-decoration:underline;">unsubscribe here</a>.<br>Questions? <a href="mailto:${REPLY_TO}" style="color:${MUTED};text-decoration:underline;">${REPLY_TO}</a>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

export function maskEmail(email: string): string {
  const [local = "", domain = ""] = email.split("@");
  const dot = domain.lastIndexOf(".");
  const name = dot > 0 ? domain.slice(0, dot) : domain;
  const tld = dot > 0 ? domain.slice(dot) : "";
  return `${local.slice(0, 1)}***@${name.slice(0, 1)}***${tld}`;
}

export type Audience = {
  eligible: Array<{ id: string; email: string; first_name: string | null }>;
  excluded: Record<string, number>;
  total_members: number;
};

/**
 * Eligible = consented, status "active", valid address, not on the marketing
 * suppression list (unsubscribed, bounced, complained, manual), one per lower(email).
 */
export function selectAudience(members: Member[], suppressions: Array<{ email: string; reason: string }>): Audience {
  const suppressed = new Map(suppressions.map((s) => [String(s.email).trim().toLowerCase(), s.reason]));
  const excluded: Record<string, number> = {};
  const bump = (reason: string) => { excluded[reason] = (excluded[reason] ?? 0) + 1; };
  const seen = new Set<string>();
  const eligible: Audience["eligible"] = [];
  for (const m of members) {
    const email = String(m.email ?? "").trim().toLowerCase();
    if (m.marketing_consent !== true) { bump("no_marketing_consent"); continue; }
    const status = String(m.status ?? "").trim().toLowerCase();
    if (status !== "active") { bump(`status_${status || "missing"}`); continue; }
    if (!EMAIL_RE.test(email)) { bump("invalid_email"); continue; }
    if (suppressed.has(email)) { bump(`suppressed_${suppressed.get(email)}`); continue; }
    if (seen.has(email)) { bump("duplicate_email"); continue; }
    seen.add(email);
    eligible.push({ id: m.id, email, first_name: m.first_name });
  }
  return { eligible, excluded, total_members: members.length };
}
