import { strict as assert } from "node:assert";

const schema = await Deno.readTextFile(
  new URL("../../../drizzle/migrations/0030_create_ai_agent_messages.sql", import.meta.url),
);
const grants = await Deno.readTextFile(
  new URL("../../../drizzle/migrations/0031_restrict_ai_agent_message_grants.sql", import.meta.url),
);
const normalizedSchema = schema.replace(/\s+/g, " ").toLowerCase();
const normalizedGrants = grants.replace(/\s+/g, " ").toLowerCase();

Deno.test("AI agent messages are readable only by admin staff", () => {
  assert.ok(normalizedSchema.includes("alter table public.ai_agent_messages enable row level security"));
  assert.ok(normalizedSchema.includes("for select to authenticated"));
  assert.ok(normalizedSchema.includes("public.has_role((select auth.uid()), 'admin')"));
  assert.ok(normalizedSchema.includes("public.has_role((select auth.uid()), 'office_admin')"));
  assert.ok(!normalizedSchema.includes("using (true)"));
});

Deno.test("signed-in and anonymous roles cannot write AI agent messages", () => {
  assert.ok(normalizedGrants.includes("revoke all on public.ai_agent_messages from public, anon, authenticated"));
  assert.ok(normalizedGrants.includes("grant select on public.ai_agent_messages to authenticated"));
  assert.ok(!normalizedGrants.includes("grant insert"));
  assert.ok(!normalizedGrants.includes("grant update"));
  assert.ok(!normalizedGrants.includes("grant delete"));
});

Deno.test("trusted backend services retain full AI agent message access", () => {
  assert.ok(normalizedGrants.includes("grant all on public.ai_agent_messages to service_role"));
});

Deno.test("authorized staff receive AI agent message live updates", () => {
  assert.ok(normalizedSchema.includes("alter publication supabase_realtime add table public.ai_agent_messages"));
});
