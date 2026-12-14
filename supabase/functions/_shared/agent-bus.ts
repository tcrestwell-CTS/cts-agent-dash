export type AgentMessageKind = "handoff" | "request" | "report" | "alert" | "approval";

export type AgentMessage = {
  from: string;
  to: string;
  kind: AgentMessageKind;
  subject: string;
  body?: Record<string, unknown>;
  entity_type?: string | null;
  entity_id?: string | null;
  thread_id?: string;
};

// Browser roles cannot write this table; callers must use the service-role client.
export async function say(db: any, m: AgentMessage): Promise<string | undefined> {
  const { data, error } = await db.from("ai_agent_messages").insert({
    from_agent: m.from,
    to_agent: m.to,
    kind: m.kind,
    subject: m.subject,
    body: m.body ?? {},
    entity_type: m.entity_type ?? null,
    entity_id: m.entity_id ?? null,
    ...(m.thread_id ? { thread_id: m.thread_id } : {}),
  }).select("thread_id").single();

  if (error) console.error("[agent-bus]", error.message);
  return data?.thread_id;
}
