import { strict as assert } from "node:assert";
import ts from "npm:typescript@5.8.3";
import { escapeHtml } from "./rentalEmail.ts";

// Execute real function bodies with mocked network, storage and database clients.
// No server imports, email delivery, credential access, or live records in tests.
async function loadFunction(path: string, client: unknown, options: {
  secret?: string; fetch?: (url: string, init: RequestInit) => Promise<Response>;
  logs?: unknown[][];
} = {}) {
  const source = (await Deno.readTextFile(new URL(path, import.meta.url)))
    .replace(/^import .*;\n/gm, "");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  }).outputText;
  let handler: (req: Request) => Promise<Response> = async () => { throw new Error("Missing handler"); };
  const emails: Record<string, any>[] = [];
  const serve = (callback: typeof handler) => { handler = callback; };
  const logs = options.logs || [];
  const logger = { log: (...args: unknown[]) => logs.push(args), warn: () => {}, error: () => {} };
  class Resend {
    emails = { send: (email: Record<string, any>) => {
      emails.push(email); return Promise.resolve({ data: { id: "mock-email" }, error: null });
    } };
  }
  const env = {
    SUPABASE_URL: "https://backend.example.invalid", SUPABASE_SERVICE_ROLE_KEY: "mock-service",
    SUPABASE_ANON_KEY: "mock-anon", CW_AGENT_SECRET: options.secret, RESEND_API_KEY: "mock-resend",
  };
  new Function("Deno", "serve", "createClient", "fetch", "console", "escapeHtml", "resolveBrandRow", "Resend", compiled)(
    { serve, env: { get: (key: keyof typeof env) => env[key] } }, serve, () => client,
    options.fetch || (() => { throw new Error("Network forbidden in dry test"); }), logger, escapeHtml,
    () => null, Resend,
  );
  return { handler, emails, logs };
}

Deno.test("health probe rejects the removed fallback credential", async () => {
  const s = await loadFunction("../health-check/index.ts", {}, { secret: "configured-test-only" });
  const response = await s.handler(new Request("https://example.invalid", {
    headers: { "x-agent-secret": "crestwell-agent-2024" },
  }));
  assert.equal(response.status, 401);
});
Deno.test("health probe fails closed when no credential is configured", async () => {
  const s = await loadFunction("../health-check/index.ts", {});
  assert.equal((await s.handler(new Request("https://example.invalid"))).status, 401);
});

Deno.test("onboarding email encodes caller names as text", async () => {
  let sent: Record<string, any> | undefined;
  const chain: any = { select: () => chain, eq: () => chain, limit: () => chain,
    maybeSingle: () => Promise.resolve({ data: null }), insert: () => Promise.resolve({ error: null }) };
  const client = { from: () => chain, storage: { from: () => ({
    createSignedUrl: () => Promise.resolve({ data: { signedUrl: "https://downloads.example.invalid/guide" } }),
  }) } };
  const s = await loadFunction("../send-onboarding-guide/index.ts", client, {
    fetch: async (_url, init) => { sent = JSON.parse(String(init.body)); return new Response("{}", { status: 200 }); },
  });
  const response = await s.handler(new Request("https://example.invalid", {
    method: "POST", body: JSON.stringify({ email: "test@example.invalid", full_name: '<img src=x onerror="attack()">' }),
  }));
  assert.equal(response.status, 200);
  assert.ok(sent?.html.includes("&lt;img src=x onerror=&quot;attack()&quot;&gt;"));
  assert.ok(!sent?.html.includes('<img src=x onerror="attack()">'));
});

function portalClient(blockTrip: string, itemTrip: string) {
  const writes: string[] = [];
  return { writes, auth: { getUser: () => Promise.resolve({ data: { user: { id: "test-user" } }, error: null }),
    admin: { getUserById: () => Promise.resolve({ data: { user: { email: "test-agent@example.invalid" } } }) } },
    from: (table: string) => {
      const filters: Record<string, unknown> = {};
      let writing = false;
      const resolve = (many = false): any => {
        if (writing) return { data: { id: "mock-write" }, error: null };
        const rows: Record<string, any> = {
          client_profiles: { client_id: "own-client", auth_user_id: "test-user" }, clients: { id: "own-client", name: "<b>Client</b>", email: "test@example.invalid", user_id: "agent" },
          trips: { id: "own-trip", client_id: "own-client", user_id: "agent", trip_name: "Test" },
          option_blocks: { id: "block", trip_id: blockTrip, title: "Options" },
          itinerary_items: { id: "item", option_block_id: "block", trip_id: itemTrip, title: "Selected" },
        };
        const row = rows[table];
        const match = row && Object.entries(filters).every(([key, value]) => row[key] === value);
        return { data: many ? (match ? [row] : []) : (match ? row : null), error: null };
      };
      const chain: any = { select: () => chain, eq: (key: string, value: unknown) => { filters[key] = value; return chain; },
        single: () => Promise.resolve(resolve()), maybeSingle: () => Promise.resolve(resolve()),
        insert: () => { writing = true; writes.push(table); return chain; },
        upsert: () => { writing = true; writes.push(table); return chain; },
        then: (callback: (value: unknown) => unknown) => Promise.resolve(resolve(true)).then(callback),
      };
      return chain;
    },
  };
}
async function selectOption(blockTrip: string, itemTrip: string) {
  const client = portalClient(blockTrip, itemTrip);
  const s = await loadFunction("../portal-data/index.ts", client);
  const response = await s.handler(new Request("https://example.invalid?resource=select-option", {
    method: "POST", headers: { authorization: "Bearer test-only" },
    body: JSON.stringify({ tripId: "own-trip", optionBlockId: "block", selectedItemId: "item" }),
  }));
  return { response, writes: client.writes };
}
Deno.test("portal rejects a foreign option block before writing", async () => {
  const s = await selectOption("foreign-trip", "own-trip");
  assert.equal(s.response.status, 400); assert.deepEqual(s.writes, []);
});
Deno.test("portal rejects a foreign item before writing", async () => {
  const s = await selectOption("own-trip", "foreign-trip");
  assert.equal(s.response.status, 400); assert.deepEqual(s.writes, []);
});
Deno.test("portal still saves same-trip options", async () => {
  const s = await selectOption("own-trip", "own-trip");
  assert.equal(s.response.status, 200); assert.ok(s.writes.includes("client_option_selections"));
});
Deno.test("portal message email encodes both client name and message", async () => {
  const client = portalClient("own-trip", "own-trip");
  const s = await loadFunction("../portal-data/index.ts", client);
  const response = await s.handler(new Request("https://example.invalid?resource=messages", {
    method: "POST", headers: { authorization: "Bearer test-only" },
    body: JSON.stringify({ message: '<a href="https://attacker.invalid">click</a>' }),
  }));
  assert.equal(response.status, 201); assert.equal(s.emails.length, 1);
  assert.ok(s.emails[0].html.includes("&lt;b&gt;Client&lt;/b&gt;"));
  assert.ok(s.emails[0].html.includes("&lt;a href=&quot;https://attacker.invalid&quot;&gt;click&lt;/a&gt;"));
  assert.ok(!s.emails[0].html.includes('<a href="https://attacker.invalid">'));
});

for (const [path, selector] of [
  ["../portal-data/index.ts", "Itinerary approval"],
  ["../send-email/index.ts", "Sending"],
  ["../cc-authorization/index.ts", "OAuth"],
  ["../chris/index.ts", "Nurture"],
] as const) {
  Deno.test(`${path}: targeted diagnostics never emit recipient identities`, async () => {
    const source = await Deno.readTextFile(new URL(path, import.meta.url));
    const tree = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
    const calls: string[] = [];
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node) && node.expression.getText(tree) === "console.log") {
        const text = node.getText(tree);
        if (text.includes(selector) && (selector !== "Nurture" || text.includes("client.email") || text.includes("Nurture email sent"))) calls.push(text);
      }
      ts.forEachChild(node, visit);
    };
    visit(tree);
    assert.ok(calls.length > 0);
    const logs: unknown[][] = [];
    const recipient = "private-recipient@example.invalid";
    for (const call of calls) {
      const compiled = ts.transpileModule(call, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
      new Function("console", "template", "to", "user", "client", "nurtureStep", "emailData", "agentEmail", "sendRes", compiled)(
        { log: (...args: unknown[]) => logs.push(args) }, "custom", recipient, { email: recipient },
        { email: recipient }, { step: "mock" }, { id: "mock" }, recipient, { error: null },
      );
    }
    assert.ok(!JSON.stringify(logs).includes(recipient));
  });
}

const migration = await Deno.readTextFile(new URL("../../../drizzle/migrations/0023_selected_msc_catalog_and_blog_read_security.sql", import.meta.url));
for (const table of ["msc_fares", "msc_cruises", "msc_items", "msc_cabin_details", "msc_itineraries", "msc_ports", "msc_ships"]) {
  Deno.test(`${table}: catalog policy permits only assigned advisor and staff roles`, () => {
    const statement = migration.split(";").find((sql) => sql.includes(`ON public.${table} TO`));
    assert.ok(statement);
    assert.ok(statement.includes("TO authenticated USING"));
    const roles = Array.from(statement.matchAll(/has_role\(\(select auth.uid\(\)\), '([^']+)'\)/g), (match) => match[1]);
    assert.deepEqual(roles, ["user", "admin", "office_admin"]);
    assert.ok(!statement.includes("USING (true)"));
  });
}
Deno.test("public articles exclude unpublished and future-scheduled drafts", () => {
  const statement = migration.split(";").find((sql) => sql.includes("ON public.blog_posts"));
  assert.ok(statement?.includes("published_at IS NOT NULL AND published_at <= now()"));
  assert.ok(statement?.includes("TO anon, authenticated"));
});