/**
 * The agents that can have their own login, as the workbook's Latin names them
 * (the "Agent" / "Regional" columns: "TANGERANG唐格朗" → "TANGERANG").
 *
 * Kept on its own, free of SheetJS, because the login route needs the list and
 * should not load a spreadsheet library to check a password. An agent added
 * here can be given a login (AUTH_AGENT_ACCOUNTS) and is filtered for by
 * agentScope.ts; an agent missing here is invisible to every agent login.
 */
export const AGENTS = [
  'TANGERANG', 'BEKASI', 'BOGOR', 'DEPOK', 'BANDUNG',
  'SEMARANG', 'YOGYAKARTA', 'SURABAYA', 'BALI', 'JAKARTA',
] as const
export type AgentName = (typeof AGENTS)[number]
export const AGENT_SET: ReadonlySet<string> = new Set(AGENTS)

/** "TANGERANG唐格朗", "TANGERANG-唐格朗", " tangerang " → "TANGERANG" */
export const agentOf = (v: unknown): string =>
  String(v ?? '').replace(/[^A-Za-z]+/g, ' ').trim().toUpperCase()

export const isAgentName = (s: unknown): s is AgentName => typeof s === 'string' && AGENT_SET.has(s)
