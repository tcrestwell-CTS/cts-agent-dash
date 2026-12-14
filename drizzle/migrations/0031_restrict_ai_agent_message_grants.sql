revoke all on public.ai_agent_messages from public, anon, authenticated;
grant select on public.ai_agent_messages to authenticated;
grant all on public.ai_agent_messages to service_role;