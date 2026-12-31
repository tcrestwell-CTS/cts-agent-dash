import assert from "node:assert/strict";
import { AGENCY_SIGNATURE, enforceAgencySignature } from "./signature.ts";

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
