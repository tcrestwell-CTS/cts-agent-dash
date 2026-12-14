import { strict as assert } from "node:assert";
import { say } from "./agent-bus.ts";

type InsertResult = {
  data: { thread_id: string } | null;
  error: { message: string } | null;
};

function mockDb(result: InsertResult) {
  const call: { table?: string; payload?: Record<string, unknown>; selection?: string } = {};
  const db = {
    from(table: string) {
      call.table = table;
      return {
        insert(payload: Record<string, unknown>) {
          call.payload = payload;
          return {
            select(selection: string) {
              call.selection = selection;
              return { single: async () => result };
            },
          };
        },
      };
    },
  };
  return { db, call };
}

Deno.test("say inserts an agent message with defaults and returns its new thread", async () => {
  const { db, call } = mockDb({ data: { thread_id: "thread-new" }, error: null });
  const threadId = await say(db, {
    from: "tiara",
    to: "terrance",
    kind: "handoff",
    subject: "Qualified lead",
  });

  assert.equal(threadId, "thread-new");
  assert.equal(call.table, "ai_agent_messages");
  assert.equal(call.selection, "thread_id");
  assert.deepEqual(call.payload, {
    from_agent: "tiara",
    to_agent: "terrance",
    kind: "handoff",
    subject: "Qualified lead",
    body: {},
    entity_type: null,
    entity_id: null,
  });
});

Deno.test("say preserves message details and an existing thread", async () => {
  const { db, call } = mockDb({ data: { thread_id: "thread-existing" }, error: null });
  const threadId = await say(db, {
    from: "terrance",
    to: "nadia",
    kind: "request",
    subject: "Prepare proposal",
    body: { lead_id: "lead-1" },
    entity_type: "lead",
    entity_id: "eaa7a4c6-76cd-4b75-bbb0-8c9514d2807f",
    thread_id: "thread-existing",
  });

  assert.equal(threadId, "thread-existing");
  assert.deepEqual(call.payload, {
    from_agent: "terrance",
    to_agent: "nadia",
    kind: "request",
    subject: "Prepare proposal",
    body: { lead_id: "lead-1" },
    entity_type: "lead",
    entity_id: "eaa7a4c6-76cd-4b75-bbb0-8c9514d2807f",
    thread_id: "thread-existing",
  });
});

Deno.test("say logs database errors without throwing or returning a thread", async () => {
  const { db } = mockDb({ data: null, error: { message: "insert failed" } });
  const errors: unknown[][] = [];
  const originalError = console.error;
  console.error = (...args: unknown[]) => errors.push(args);
  try {
    const threadId = await say(db, {
      from: "nadia",
      to: "kandi",
      kind: "alert",
      subject: "Payment mismatch",
    });
    assert.equal(threadId, undefined);
  } finally {
    console.error = originalError;
  }
  assert.deepEqual(errors, [["[agent-bus]", "insert failed"]]);
});
