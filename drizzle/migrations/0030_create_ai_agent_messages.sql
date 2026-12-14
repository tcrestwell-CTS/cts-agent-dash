create table public.ai_agent_messages (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  thread_id uuid not null default gen_random_uuid(),
  from_agent text not null,
  to_agent text not null,
  kind text not null check (kind in ('handoff','request','report','alert','approval')),
  subject text not null,
  body jsonb not null default '{}'::jsonb,
  entity_type text,
  entity_id uuid,
  status text not null default 'sent' check (status in ('sent','received','done','failed','held')),
  handled_at timestamptz
);

grant select on public.ai_agent_messages to authenticated;
grant all on public.ai_agent_messages to service_role;

alter table public.ai_agent_messages enable row level security;

create policy "staff read ai agent messages"
  on public.ai_agent_messages
  for select
  to authenticated
  using (
    (select public.has_role((select auth.uid()), 'admin'))
    or (select public.has_role((select auth.uid()), 'office_admin'))
  );

create index ai_agent_messages_created_idx on public.ai_agent_messages (created_at desc);
create index ai_agent_messages_thread_idx on public.ai_agent_messages (thread_id);
create index ai_agent_messages_inbox_idx on public.ai_agent_messages (to_agent, status);

alter publication supabase_realtime add table public.ai_agent_messages;