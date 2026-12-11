import { strict as assert } from "node:assert";
import ts from "npm:typescript@5.8.3";

// Execute the real handler in an isolated sandbox: all storage, DB and email I/O is mocked.
// Deliberately do not import index.ts: its top-level serve() must never start during tests.
const original = await Deno.readTextFile(new URL("./index.ts", import.meta.url));
const source = original
  .replace(/^import .*;\n/gm, "")
  .replace(/const RequestSchema = z\.object\([\s\S]*?\n\}\);/, `const RequestSchema = {
    safeParse: (input: any) => ({ success: true, data: { skip_docs: false, docs_only: false, ...input } }),
  };`);
const compiled = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
}).outputText;

const PATHS = [
  "onboarding/CTN_Agent_Setup_Guide.pdf",
  "onboarding/CareerOverview_BecomingATravelAdvisor.pdf",
  "CTN-Association-Accreditation-Guide.pdf",
];

function sandbox(options: { missing?: string[]; throwing?: string[]; emailStatus?: number; existing?: boolean } = {}) {
  const signed: Array<{ bucket: string; path: string; seconds: number }> = [];
  const emails: Array<Record<string, any>> = [];
  const updates: Array<Record<string, any>> = [];
  const operations: string[] = [];
  const client = {
    storage: {
      from: (bucket: string) => ({
        createSignedUrl: (path: string, seconds: number) => {
          signed.push({ bucket, path, seconds });
          if (options.throwing?.includes(path)) throw new Error("Mock storage failure");
          return Promise.resolve(options.missing?.includes(path)
            ? { data: null, error: { message: "Mock missing file" } }
            : { data: { signedUrl: `https://downloads.example.invalid/${path}?token=test-only` }, error: null });
        },
      }),
    },
    auth: { admin: { listUsers: () => Promise.resolve({ data: { users: options.existing
      ? [{ id: "test-agent", email: "agent@example.invalid", user_metadata: {} }]
      : [] } }) } },
    from: (table: string) => {
      let inserted = false;
      const chain: any = {
        select: () => chain,
        eq: () => chain,
        order: () => chain,
        limit: () => chain,
        insert: () => { inserted = true; operations.push(`insert:${table}`); return chain; },
        upsert: () => chain,
        update: (value: Record<string, any>) => {
          if (table === "ctn_approval_log") updates.push(value);
          return chain;
        },
        single: () => Promise.resolve({ data: { id: `test-${table}` }, error: null }),
        maybeSingle: () => Promise.resolve({
          data: table === "user_roles" ? { user_id: "test-admin", role: "user" } : null,
          error: null,
        }),
        then: (resolve: (value: unknown) => unknown) => resolve({ data: inserted ? { id: `test-${table}` } : null, error: null }),
      };
      return chain;
    },
  };
  let handler: (request: Request) => Promise<Response> = async () => { throw new Error("Handler not registered"); };
  const evaluate = new Function("Deno", "fetch", "console", "serve", "createClient", "corsHeaders", `${compiled}; return sendOnboardingDocs;`);
  const docs: (client: unknown, email: string, name?: string) => Promise<any> = evaluate(
    { env: { get: (key: string) => ({
      SUPABASE_URL: "https://backend.example.invalid",
      SUPABASE_SERVICE_ROLE_KEY: "mock-service-key",
      CTN_APPROVE_SECRET: "mock-approval-key",
    } as Record<string, string>)[key] } },
    async (url: string, init: RequestInit) => {
      assert.equal(url, "https://backend.example.invalid/functions/v1/send-email");
      const email = JSON.parse(String(init.body));
      operations.push(`email:${email.template}`);
      emails.push(email);
      return new Response("{}", { status: options.emailStatus || 200 });
    },
    { log: () => {}, warn: () => {}, error: () => {} },
    (callback: typeof handler) => { handler = callback; },
    () => client,
    {},
  );
  return { signed, emails, updates, operations, docs: () => docs(client, "agent@example.invalid", "Test"),
    invoke: (flags: Record<string, boolean> = {}) => handler(new Request("https://backend.example.invalid/ctn-approve", {
      method: "POST", headers: { "x-agent-secret": "mock-approval-key", "Content-Type": "application/json" },
      body: JSON.stringify({ email: "agent@example.invalid", first_name: "Test", plan: "professional", ...flags }),
    })) };
}

Deno.test("all three real guides get seven-day links in a single email", async () => {
  const s = sandbox();
  const result = await s.docs();
  assert.deepEqual(s.signed, PATHS.map((path) => ({ bucket: "agent-documents", path, seconds: 604800 })));
  assert.deepEqual(result, { docs_sent: true, docs_missing: [], docs_error: null });
  assert.equal(s.emails.length, 1);
  assert.equal(s.emails[0].attachments, undefined);
  assert.equal(s.emails[0].to, "agent@example.invalid");
  assert.ok(s.emails[0].customHtml.includes('href="https://www.crestwelltravels.com/onboarding"'));
});

Deno.test("one missing guide is recorded while available links are sent", async () => {
  const s = sandbox({ missing: [PATHS[1]] });
  const result = await s.docs();
  assert.equal(result.docs_sent, true);
  assert.deepEqual(result.docs_missing, [PATHS[1]]);
  assert.equal(s.emails.length, 1);
  assert.ok(!s.emails[0].customHtml.includes("CareerOverview_BecomingATravelAdvisor.pdf"));
});

Deno.test("a thrown signing error does not prevent the other guides", async () => {
  const s = sandbox({ throwing: [PATHS[0]] });
  assert.deepEqual((await s.docs()).docs_missing, [PATHS[0]]);
  assert.equal(s.signed.length, 3);
  assert.equal(s.emails.length, 1);
});

Deno.test("no signed guides means false, an error, and no email", async () => {
  const s = sandbox({ missing: PATHS });
  const result = await s.docs();
  assert.equal(result.docs_sent, false);
  assert.deepEqual(result.docs_missing, PATHS);
  assert.equal(result.docs_error, "No onboarding guides could be signed; document email was not sent");
  assert.equal(s.emails.length, 0);
});

Deno.test("send-email failure cannot report docs_sent true", async () => {
  const s = sandbox({ emailStatus: 502 });
  const result = await s.docs();
  assert.equal(result.docs_sent, false);
  assert.equal(result.docs_error, "Onboarding document email failed (HTTP 502)");
  assert.equal(s.emails.length, 1);
});

Deno.test("invitation precedes guides and partial availability reaches approval details", async () => {
  const s = sandbox({ missing: [PATHS[2]] });
  const response = await s.invoke();
  await response.text();
  assert.equal(response.status, 200);
  assert.deepEqual(s.emails.map((email) => email.template), ["agent_invitation", "custom"]);
  const final = s.updates.at(-1);
  assert.deepEqual(final?.details, { docs_sent: true, docs_missing: [PATHS[2]], docs_error: null, docs_skipped: false });
  assert.equal(final?.status, "succeeded");
});

Deno.test("skip_docs retains invitation-only behavior", async () => {
  const s = sandbox();
  const response = await s.invoke({ skip_docs: true });
  await response.text();
  assert.equal(response.status, 200);
  assert.equal(s.signed.length, 0);
  assert.deepEqual(s.emails.map((email) => email.template), ["agent_invitation"]);
  assert.equal(s.updates.at(-1)?.details.docs_sent, false);
  assert.equal(s.updates.at(-1)?.details.docs_skipped, true);
});

Deno.test("docs_only sends guides without an invitation and records missing paths", async () => {
  const s = sandbox({ missing: [PATHS[1]] });
  const response = await s.invoke({ docs_only: true });
  assert.equal((await response.json()).docs_sent, true);
  assert.equal(response.status, 200);
  assert.deepEqual(s.emails.map((email) => email.template), ["custom"]);
  assert.deepEqual(s.updates.at(-1)?.details.docs_missing, [PATHS[1]]);
  assert.ok(!s.operations.includes("insert:invitations"));
});

Deno.test("docs_only with no guides records failure details without sending", async () => {
  const s = sandbox({ missing: PATHS });
  const response = await s.invoke({ docs_only: true });
  await response.text();
  assert.equal(response.status, 500);
  assert.equal(s.emails.length, 0);
  assert.ok(s.updates.some((row) => row.details?.docs_sent === false && row.details.docs_missing.length === 3));
  assert.equal(s.updates.at(-1)?.status, "failed");
});

Deno.test("existing-user flow records a failed docs send without changing account success", async () => {
  const s = sandbox({ existing: true, missing: PATHS });
  const response = await s.invoke();
  assert.equal((await response.json()).docs_sent, false);
  assert.equal(response.status, 200);
  assert.equal(s.emails.length, 0);
  assert.equal(s.updates.at(-1)?.status, "succeeded");
  assert.deepEqual(s.updates.at(-1)?.details.docs_missing, PATHS);
  assert.ok(s.updates.at(-1)?.error);
});