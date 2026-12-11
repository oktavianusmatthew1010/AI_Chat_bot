// Which market the console opens on after login (owner 2026-11-13, staging:
// "when I create a user or agent under the selected market, login still
// defaults to PH").
// - Agent: one of the markets they are an agent in (the remembered one if it is
//   among them, else the first). Every agent call is scoped to the market, so
//   opening an MXN agent on PH shows an empty queue.
// - Manager with assigned markets: the remembered market if allowed, else the
//   first assigned one.
// - Everyone else (owner, viewer, manager of every market): the remembered
//   market, else this server's default.
export function pickStartMarket(opts: {
  role: string;
  saved: string | null;
  fallback: string;
  agentMarkets?: string[] | null;
  allowed?: string[] | null;
}): string {
  const saved = opts.saved?.toUpperCase() || null;
  const pick = (list: string[] | null | undefined): string | null => {
    const l = (list ?? []).map((c) => c.toUpperCase());
    if (!l.length) return null;
    return saved && l.includes(saved) ? saved : l[0]!;
  };
  if (opts.role === 'agent') return pick(opts.agentMarkets) ?? opts.fallback;
  return pick(opts.allowed) ?? saved ?? opts.fallback;
}
