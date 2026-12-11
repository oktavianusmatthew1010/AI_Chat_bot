// One look for agent status everywhere (owner request 2026-10-03): capital
// labels and a colour per status — green = accepting chats, red = not
// accepting, grey = off duty (same colours as Reports → Agent activity).
export type AgentStatusKey = 'accepting' | 'not_accepting' | 'off_duty';

export const AGENT_STATUS: Record<AgentStatusKey, {
  label: string; short: string;
  /** Solid, for the selected button / a coloured <select>. */ solid: string;
  /** Soft, for chips and unselected options. */ soft: string;
  dot: string; hex: string;
}> = {
  accepting: { label: 'ACCEPTING CHATS', short: 'ACCEPTING', solid: 'bg-emerald-600 border-emerald-600 text-white', soft: 'bg-emerald-50 text-emerald-700 border-emerald-200', dot: 'bg-emerald-500', hex: '#059669' },
  not_accepting: { label: 'NOT ACCEPTING', short: 'NOT ACCEPTING', solid: 'bg-red-600 border-red-600 text-white', soft: 'bg-red-50 text-red-700 border-red-200', dot: 'bg-red-500', hex: '#dc2626' },
  off_duty: { label: 'OFF DUTY', short: 'OFF DUTY', solid: 'bg-slate-500 border-slate-500 text-white', soft: 'bg-slate-100 text-slate-600 border-slate-200', dot: 'bg-slate-400', hex: '#64748b' },
};
export const AGENT_STATUS_ORDER: AgentStatusKey[] = ['accepting', 'not_accepting', 'off_duty'];
export const agentStatusMeta = (s: string | null | undefined) => AGENT_STATUS[(s as AgentStatusKey)] ?? AGENT_STATUS.off_duty;
