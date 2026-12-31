import assert from "node:assert/strict";
import { AGENCY_SIGNATURE, OWNER_CONTACT, advisorSignature, enforceAgencySignature, resolveProposalAdvisor } from "./signature.ts";

Deno.test("replaces a client-contact closing with the agency signature", () => {
  const result = enforceAgencySignature(`# Sample Proposal\n\nThank you for considering this trip.\n\nWarm regards,\n\n**Tim Crestwell**\nclient@example.com | (555) 555-0100`);
  assert.equal(result, `# Sample Proposal\n\nThank you for considering this trip.\n\n${AGENCY_SIGNATURE}`);
  assert.equal(result.includes("client@example.com"), false);
  assert.equal(result.includes("(555) 555-0100"), false);
});

Deno.test("removes an AI-agent footer before adding the agency signature", () => {
  const result = enforceAgencySignature(`# Sample Proposal\n\nNext steps go here.\n\n---\n*Terrance (Agent 3) — Qualified*`);
  assert.equal(result, `# Sample Proposal\n\nNext steps go here.\n\n${AGENCY_SIGNATURE}`);
  assert.equal(result.includes("Terrance"), false);
});

Deno.test("does not duplicate an already correct signature", () => {
  const result = enforceAgencySignature(`# Sample Proposal\n\n${AGENCY_SIGNATURE}`);
  assert.equal(result, `# Sample Proposal\n\n${AGENCY_SIGNATURE}`);
  assert.equal(result.split(AGENCY_SIGNATURE).length, 2);
});

Deno.test("adds the agency signature to a draft with no closing", () => {
  const result = enforceAgencySignature("# Sample Proposal\n\nNext steps go here.");
  assert.equal(result, `# Sample Proposal\n\nNext steps go here.\n\n${AGENCY_SIGNATURE}`);
});

const assignedAdvisor = {
  name: "Latrina Washington", title: "Travel Advisor", agency: "Groovin 'n' Cruisin",
  email: "advisor@example.com", phone: "313-555-0100",
};

function mockAdmin(profile: unknown, branding: unknown, email = "account@example.com", lookupError: unknown = null) {
  const queriedIds: string[] = [];
  return {
    queriedIds,
    from: (table: string) => ({ select: (_fields: string) => ({
      eq: (_field: string, id: string) => {
        queriedIds.push(id);
        return { maybeSingle: () => Promise.resolve({ data: table === "profiles" ? profile : branding, error: lookupError }) };
      },
    }) }),
    auth: { admin: { getUserById: (id: string) => {
      queriedIds.push(id);
      return Promise.resolve({ data: { user: { email } }, error: null });
    } } },
  };
}

Deno.test("assigned lead uses only its advisor's saved signature and contact settings", async () => {
  const admin = mockAdmin({ full_name: assignedAdvisor.name, job_title: assignedAdvisor.title, phone: "old-phone" },
    { agency_name: assignedAdvisor.agency, email_address: assignedAdvisor.email, phone: assignedAdvisor.phone });
  const advisor = await resolveProposalAdvisor(admin, "assigned-advisor-id");
  assert.deepEqual(advisor, assignedAdvisor);
  assert.deepEqual(admin.queriedIds, ["assigned-advisor-id", "assigned-advisor-id"]);
  const result = enforceAgencySignature("# Sample Draft\n\nNext steps.\n\nWarm regards,\n**Tim Crestwell**\nclient@example.com | 555-0101", advisor);
  assert.equal(result, `# Sample Draft\n\nNext steps.\n\n${advisorSignature(assignedAdvisor)}`);
  assert.equal(result.includes("Tim Crestwell"), false);
  assert.equal(result.includes("client@example.com"), false);
});

Deno.test("unassigned lead keeps the confirmed owner contact without querying another advisor", async () => {
  const admin = mockAdmin(null, null);
  assert.deepEqual(await resolveProposalAdvisor(admin, null), OWNER_CONTACT);
  assert.deepEqual(admin.queriedIds, []);
});

Deno.test("advisor signature stays single on repeat enforcement", () => {
  const draft = `# Sample Draft\n\n${advisorSignature(assignedAdvisor)}`;
  assert.equal(enforceAgencySignature(draft, assignedAdvisor), draft);
});

Deno.test("profile contact is used when advisor branding is absent", async () => {
  const advisor = await resolveProposalAdvisor(mockAdmin({ full_name: "Saved Advisor", storefront_email: "saved@example.com", phone: "555-0102" }, null), "advisor-id");
  assert.equal(advisor.name, "Saved Advisor");
  assert.equal(advisor.email, "saved@example.com");
  assert.equal(advisor.phone, "555-0102");
});

Deno.test("advisor's own account email is the fallback, never the client's", async () => {
  const advisor = await resolveProposalAdvisor(mockAdmin({ full_name: "Saved Advisor", phone: "555-0102" }, null), "advisor-id");
  assert.equal(advisor.email, "account@example.com");
});

Deno.test("missing advisor contact fails instead of substituting owner or client", async () => {
  await assert.rejects(() => resolveProposalAdvisor(mockAdmin(null, null), "advisor-id"), /saved name/);
  await assert.rejects(() => resolveProposalAdvisor(mockAdmin({ full_name: "Saved Advisor" }, null), "advisor-id"), /saved email and phone/);
  await assert.rejects(() => resolveProposalAdvisor(mockAdmin({ full_name: "Saved Advisor", phone: "555-0102" }, null, ""), "advisor-id"), /saved email and phone/);
});

Deno.test("advisor lookup errors do not silently substitute the owner", async () => {
  await assert.rejects(() => resolveProposalAdvisor(mockAdmin(null, null, "", { message: "lookup failed" }), "advisor-id"), /Unable to load/);
});

Deno.test("owner's assigned leads retain the explicitly confirmed agency signature", async () => {
  const advisor = await resolveProposalAdvisor(mockAdmin({ full_name: "Tim Crestwell" }, { email_address: "generic@example.com" }), "owner-id");
  assert.equal(advisorSignature(advisor), AGENCY_SIGNATURE);
});
