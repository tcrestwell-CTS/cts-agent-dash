export const AGENCY_SIGNATURE = `Warm regards,

**Tim Crestwell**  
Owner | Crestwell Travel Services  
tcrestwell@crestwellgetaways.com | 888.508.6893`;

export interface ProposalAdvisor {
  name: string;
  title: string;
  agency: string;
  email: string;
  phone: string;
}

export const OWNER_CONTACT: ProposalAdvisor = {
  name: "Tim Crestwell",
  title: "Owner",
  agency: "Crestwell Travel Services",
  email: "tcrestwell@crestwellgetaways.com",
  phone: "888.508.6893",
};

/** Only advisor-owned records may supply a signature; never lead fields. */
// deno-lint-ignore no-explicit-any
export async function resolveProposalAdvisor(admin: any, assignedAgentId?: string | null): Promise<ProposalAdvisor> {
  if (!assignedAgentId) return { ...OWNER_CONTACT };
  const [profileResult, brandingResult] = await Promise.all([
    admin.from("profiles")
      .select("full_name, job_title, agency_name, storefront_email, phone")
      .eq("user_id", assignedAgentId).maybeSingle(),
    admin.from("branding_settings")
      .select("agency_name, email_address, phone")
      .eq("user_id", assignedAgentId).maybeSingle(),
  ]);
  if (profileResult.error || brandingResult.error) {
    throw new Error("Unable to load assigned advisor contact details. Please try again.");
  }
  const profile = profileResult.data;
  const branding = brandingResult.data;
  const name = profile?.full_name?.trim();
  if (!name) throw new Error("Assigned advisor needs a saved name before generating a proposal.");
  // Keep the owner's explicitly confirmed proposal contact, not the generic inbox.
  if (name === OWNER_CONTACT.name) return { ...OWNER_CONTACT };
  let email = branding?.email_address?.trim() || profile?.storefront_email?.trim();
  if (!email) {
    const { data, error } = await admin.auth.admin.getUserById(assignedAgentId);
    if (error) throw new Error("Unable to load assigned advisor email. Please try again.");
    email = data.user?.email?.trim();
  }
  const phone = branding?.phone?.trim() || profile?.phone?.trim();
  if (!email || !phone) {
    throw new Error("Assigned advisor needs a saved email and phone before generating a proposal.");
  }
  return {
    name,
    title: profile?.job_title?.trim() || "Travel Advisor",
    agency: branding?.agency_name?.trim() || profile?.agency_name?.trim() || OWNER_CONTACT.agency,
    email,
    phone,
  };
}

export function advisorSignature(advisor: ProposalAdvisor): string {
  return `Warm regards,\n\n**${advisor.name}**  \n${advisor.title} | ${advisor.agency}  \n${advisor.email} | ${advisor.phone}`;
}

const CLOSING_BLOCK = /\n(?:[ \t]*(?:Warm|Best|Kind)?[ \t]*regards,?[ \t]*|[ \t]*Sincerely,?[ \t]*|[ \t]*Warmly,?[ \t]*|[ \t]*Best wishes,?[ \t]*)\n[\s\S]*$/i;
const AGENT_FOOTER = /\n(?:[ \t]*---[ \t]*\n)?[ \t]*\*?Terrance \(Agent 3\)[\s\S]*$/i;
const OWNER_SIGNATURE = /\n[ \t]*\*\*Tim Crestwell\*\*[\s\S]*$/i;

/** Ensure the saved draft has exactly one agency-controlled closing. */
export function enforceAgencySignature(draft: string, advisor: ProposalAdvisor = OWNER_CONTACT): string {
  let body = draft.trim();
  body = body.replace(CLOSING_BLOCK, "");
  body = body.replace(AGENT_FOOTER, "");
  body = body.replace(OWNER_SIGNATURE, "");
  const escapedName = advisor.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  body = body.replace(new RegExp(`\\n[ \\t]*\\*\\*${escapedName}\\*\\*[\\s\\S]*$`, "i"), "");
  body = body.trimEnd();
  return `${body}\n\n${advisorSignature(advisor)}`;
}
