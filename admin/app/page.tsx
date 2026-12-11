'use client';
import React, { useEffect, useState } from 'react';
import { api, DEFAULT_MARKET, MARKET, savedActiveMarket, setActiveMarket, type MarketRow, type Role, type MenuId, type ActionId, type AccessLevel } from '../lib/api';
import { MarketSwitcher } from '../components/market-filter';
import { pickStartMarket } from '../lib/start-market';
import { ConversationModal, Conversations, HandoffDock, Health, KnowledgeBase, Overview, Reports, Settings, TestConsole, type ReportSection } from '../components/views';
import { UsersAndRoles } from '../components/roles';
import { ResponseTimesReport, MyResponseTimes } from '../components/agent-reports';
import { OPEN_CHAT_EVENT } from '../lib/chat-link';
import { SoundUnlockBanner } from '../components/sound-unlock';
import { Team } from '../components/team';
import { CannedResponsesManager } from '../components/canned-responses';
import { Traffic, TrafficAlerts, AgentAssignedAlerts } from '../components/traffic';
import { ContactList } from '../components/contacts';
import { LeadsPage } from '../components/leads';
import { CampaignsPage } from '../components/campaigns';
import { ShopPage } from '../components/shop';
import { Icon } from '../components/icons';
import { AgentsOnlinePill } from '../components/agents-online';
import { SoundSettingsButton } from '../components/sound-settings';
import { ToastHost } from '../components/toast-host';
import { DialogHost } from '../components/dialog-host';
import { KbDuplicateHost } from '../components/kb-duplicate';
import { AgentLog, AgentHeartbeat, AgentIdleAlerts } from '../components/agent-log';
import { TicketsPage } from '../components/tickets';
import { SupportTicketsPage } from '../components/support-tickets';
import { AgentProfile } from '../components/agent-profile';
import { Feedback } from '../components/feedback';
import { ProfileMenu } from '../components/profile-menu';
import { Archive } from '../components/archive';
import { AiErrorsReport } from '../components/ai-errors-report';
import { Markets } from '../components/markets';
import { LineChats } from '../components/line-chats';
import { AiCsReview } from '../components/ai-cs-review';
import { getReportTz, setReportTzChoice, type ReportTzLabel } from '../lib/report-tz';

type View = 'myResponseTimes' | 'overview' | 'traffic' | 'archive' | 'lineChat' | 'conversations' | 'agentLog' | 'tickets' | 'profile' | 'reports' | 'health' | 'knowledgeBase' | 'team' | 'canned' | 'markets' | 'feedback' | 'settings' | 'users' | 'contacts' | 'aiErrors' | 'responseTimes' | 'aiCsReview' | 'leads' | 'shop' | 'campaigns' | 'supportTickets';
const NAV: Array<{ id: View; label: string; icon: string; ownerOnly?: boolean; managerUp?: boolean; reviewers?: boolean; reviewersAll?: boolean }> = [
  { id: 'overview', label: 'Overview', icon: 'dashboard' },
  { id: 'traffic', label: 'Traffic', icon: 'activity' },
  { id: 'archive', label: 'Archive', icon: 'archive' },
  // Every LINE user of the market (owner 2026-11-13) — only where LINE is set up (THB).
  { id: 'lineChat', label: 'LINE Chat', icon: 'message' },
  // Leader level and above (owner 2026-10-23): the chats marked as AI errors —
  // the same report owners/managers have under Reports → AI errors.
  // AI CS Review (ReqAI TKT-0555): Leader level and above + owner / manager.
  { id: 'aiCsReview', label: 'AI CS Review', icon: 'shieldCheck', reviewersAll: true },
  { id: 'aiErrors', label: 'AI errors', icon: 'flag', reviewers: true },
  // Leader level and above (owner 2026-10-26): Chat response times with chats
  // per hour. Owners / managers have it under Reports.
  { id: 'responseTimes', label: 'Response times', icon: 'clock', reviewers: true },
  // ReqAI TKT-0913: CS / Senior agents see their own response times (Leaders have the full report).
  { id: 'myResponseTimes', label: 'My response times', icon: 'clock' },
  { id: 'conversations', label: 'Conversations', icon: 'messages' },
  // Local support tickets (owner 2026-12-06) — raised from a chat to a Team group.
  { id: 'supportTickets', label: 'Ticket Support', icon: 'ticket' },
  { id: 'profile', label: 'My profile', icon: 'user' },
  { id: 'reports', label: 'Reports', icon: 'barChart' },
  // Health and Agent Log live inside the Reports sub-menu (owner 2026-12-06): see REPORT_PAGES.
  { id: 'knowledgeBase', label: 'Knowledge Base', icon: 'book', managerUp: true },
  { id: 'team', label: 'Team', icon: 'users', managerUp: true },
  { id: 'canned', label: 'Canned Responses', icon: 'hash' },
  { id: 'markets', label: 'Market', icon: 'globe', managerUp: true },
  { id: 'feedback', label: 'Customer Feedback', icon: 'star' },
  { id: 'settings', label: 'Settings', icon: 'sliders' },
  { id: 'contacts', label: 'Contact List', icon: 'contact' },
  // Leads made from chats (owner 2026-11-17) — every role works them.
  { id: 'leads', label: 'Leads', icon: 'target' },
  // Catalog + orders in chat (owner 2026-11-27); agents handle orders.
  { id: 'shop', label: 'Katalog & Order', icon: 'bag' },
  { id: 'campaigns', label: 'Campaign', icon: 'gift' },
  // Leader level and above + owner / manager (ReqAI TKT-0653).
  { id: 'tickets', label: 'Ticket Number', icon: 'ticket', reviewersAll: true },
  { id: 'users', label: 'Users', icon: 'userCog', ownerOnly: true },
];
// Pages of their own listed at the bottom of the Reports sub-menu (owner 2026-12-06).
// Each keeps its own RBAC menu id, so access is unchanged.
const REPORT_PAGES: Array<{ id: 'health' | 'agentLog'; label: string }> = [
  { id: 'health', label: 'Health' },
  { id: 'agentLog', label: 'Agent Log' },
];
const REPORT_MENU: Array<{ id: ReportSection; label: string; badge?: string }> = [
  { id: 'saved', label: 'My saved views' },
  { id: 'summary', label: 'Summary' },
  { id: 'mtd', label: 'MTD Chat Report', badge: 'new' },
  { id: 'ratings', label: 'Likes & dislikes', badge: 'new' },
  { id: 'aiErrors', label: 'AI errors', badge: 'new' },
  { id: 'chats', label: 'Chats' },
  { id: 'heatmap', label: '↳ Total chats heatmap' },
  { id: 'agents', label: 'Agents' },
  { id: 'responseTimes', label: '↳ Chat response times' },
  { id: 'concurrency', label: '↳ Agent concurrency (hourly)' },
  { id: 'activity', label: '↳ Agent activity' },
  { id: 'customers', label: 'Customers' },
  { id: 'insights', label: 'Insights', badge: '3' },
  { id: 'ecommerce', label: 'Ecommerce' },
  { id: 'export', label: 'Export raw data' },
  { id: 'reviews', label: 'Reviews' },
];

export default function Page() {
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [role, setRole] = useState<Role>('viewer');
  const [username, setUsername] = useState('');
  const [canReviewAi, setCanReviewAi] = useState(false);
  // RBAC (owner 2026-12-05): the menus / actions this user has, from /me.
  const [menus, setMenus] = useState<Partial<Record<MenuId, AccessLevel>>>({});
  const [acts, setActs] = useState<Partial<Record<ActionId, boolean>>>({});
  const [aiErrConv, setAiErrConv] = useState<number | null>(null);
  const [view, setView] = useState<View>('overview');
  // Active market (owner request 2026-10-20): switching it remounts every view
  // (key below) so dashboard, traffic, archive and reports all reload for it.
  // Agents open on a market they are an agent in (lib/start-market, 2026-11-13).
  const [market, setMarket] = useState<string>(MARKET);
  const [markets, setMarkets] = useState<MarketRow[]>([]);
  const [reportSection, setReportSection] = useState<ReportSection>('summary');
  const [reportsOpen, setReportsOpen] = useState(false);
  // Mobile: the sidebar is a slide-in drawer behind the ☰ button (owner request 2026-10-01).
  const [menuOpen, setMenuOpen] = useState(false);
  // Desktop: left menu can be minimized to a slim icon rail or maximized to full labels
  // (owner request 2026-10-03). Remembered per browser; defaults to minimized.
  const [slim, setSlim] = useState(true);
  useEffect(() => { try { if (localStorage.getItem('aics.sidebarSlim') === '0') setSlim(false); } catch { /* storage blocked */ } }, []);
  const toggleSlim = () => setSlim((v) => { try { localStorage.setItem('aics.sidebarSlim', v ? '0' : '1'); } catch { /* storage blocked */ } return !v; });

  const switchMarket = (code: string) => { setActiveMarket(code); setMarket(code); };
  // LINE Chat menu only for markets with LINE (owner 2026-11-13: THB).
  const [lineEnabled, setLineEnabled] = useState(false);
  useEffect(() => {
    if (!authed) return;
    let live = true;
    api.lineChatsEnabled().then((r) => { if (live) setLineEnabled(!!r.enabled); }).catch(() => { if (live) setLineEnabled(false); });
    return () => { live = false; };
  }, [market, authed]);
  useEffect(() => { if (!lineEnabled && view === 'lineChat') setView(role === 'agent' ? 'conversations' : 'overview'); }, [lineEnabled]);
  // "Katalog & Order" only for E-commerce / Marketplace markets (owner 2026-12-08).
  // The server decides (src/commerce/store.ts marketAllowsShop, incl. the
  // shop_enabled override); re-checked when the market or its type changes.
  const [shopAllowed, setShopAllowed] = useState(false);
  useEffect(() => {
    if (!authed) return;
    let live = true;
    api.shopCompanies().then((r) => { if (live) setShopAllowed(!!r.allowed); }).catch(() => { if (live) setShopAllowed(false); });
    return () => { live = false; };
  }, [market, authed, markets]);
  useEffect(() => { if (!shopAllowed && view === 'shop') setView(role === 'agent' ? 'conversations' : 'overview'); }, [shopAllowed]);
  // "Ticket Number" (the external ReqAI ticket list) is hidden while the market
  // uses local Ticket Support instead (owner 2026-12-07). Unknown (meta not
  // readable) keeps the old behaviour.
  const [localTickets, setLocalTickets] = useState(false);
  useEffect(() => {
    if (!authed) return;
    let live = true;
    api.supportTicketMeta().then((r) => { if (live) setLocalTickets(!!r.ok && !!r.local); }).catch(() => { if (live) setLocalTickets(false); });
    return () => { live = false; };
  }, [market, authed]);
  useEffect(() => { if (localTickets && view === 'tickets') setView(role === 'agent' ? 'conversations' : 'supportTickets'); }, [localTickets]);
  const reloadMarkets = () => api.markets().then((r) => {
    setMarkets(r.markets);
    // A remembered market that no longer exists (or isn't assigned to this
    // manager, owner 2026-11-09) → this server's market, else the first one
    // the user may see.
    const has = (c: string) => r.markets.some((x) => x.code === c);
    if (!has(MARKET)) switchMarket(has(DEFAULT_MARKET) ? DEFAULT_MARKET : (r.markets[0]?.code ?? DEFAULT_MARKET));
  }).catch(() => {});
  const startSession = (r: Role, me?: { markets?: string[] | null; agentMarkets?: string[] }) => {
    switchMarket(pickStartMarket({ role: r, saved: savedActiveMarket(), fallback: DEFAULT_MARKET, agentMarkets: me?.agentMarkets, allowed: me?.markets }));
    if (r !== 'agent') void reloadMarkets();
  };

  useEffect(() => {
    api.me().then((m) => {
      if (m.ok) { const r = m.role ?? 'viewer'; startSession(r, m); setRole(r); setUsername(m.user ?? ''); setCanReviewAi(!!m.canReviewAi); setMenus(m.menus ?? {}); setActs(m.actions ?? {}); if (r === 'agent') setView('conversations'); else if (m.menus && m.menus.overview === 'none') setView((NAV.find((n) => m.menus![n.id as MenuId] && m.menus![n.id as MenuId] !== 'none')?.id ?? 'overview') as View);
        // Back on the page the time zone was switched from (RRFX UAT TC-GLB-003): the switch reloads.
        try { const back = sessionStorage.getItem(TZ_RETURN_KEY); if (back) { sessionStorage.removeItem(TZ_RETURN_KEY); setView(back as View); } } catch { /* storage blocked */ } }
      setAuthed(!!m.ok);
    }).catch(() => setAuthed(false));
  }, []);

  if (authed === null) return <div className="min-h-screen flex items-center justify-center text-slate-400">Loading…</div>;
  if (!authed) return <Login onOk={async (r, u) => { const m = await api.me().catch(() => null); startSession(r, m ?? undefined); setMenus(m?.menus ?? {}); setActs(m?.actions ?? {}); setCanReviewAi(!!m?.canReviewAi); setAuthed(true); setRole(r); setUsername(u); if (r === 'agent') setView('conversations'); else if (m?.menus && m.menus.overview === 'none') setView((NAV.find((n) => m.menus![n.id as MenuId] && m.menus![n.id as MenuId] !== 'none')?.id ?? 'overview') as View); }} />;

  const canEdit = role === 'owner' || role === 'manager';
  // Menu access (RBAC): None / View / Edit per menu + actions, set per role and user in Users › Role & akses.
  const lv = (id: MenuId): AccessLevel => menus[id] ?? 'none';
  const sees = (id: MenuId) => lv(id) !== 'none';
  const edits = (id: MenuId) => lv(id) === 'edit';
  const replies = !!acts.reply_chat;
  const RBAC_MENUS: string[] = ['overview', 'traffic', 'archive', 'lineChat', 'conversations', 'supportTickets', 'feedback', 'reports', 'health', 'agentLog', 'knowledgeBase', 'canned', 'team', 'settings', 'markets', 'contacts', 'leads', 'shop', 'campaigns', 'users'];
  // Agent-level menus (AI CS Review, Ticket Number, response times, My profile) keep their own rules.
  const reportPages = REPORT_PAGES.filter((p) => sees(p.id));
  const inReports = view === 'reports' || reportPages.some((p) => p.id === view);
  const nav = NAV.filter((n) => n.id === 'reports' ? sees('reports') || reportPages.length > 0
    : RBAC_MENUS.includes(n.id) ? sees(n.id as MenuId) && (n.id !== 'lineChat' || lineEnabled) && (n.id !== 'shop' || shopAllowed)
    : n.id === 'tickets' ? canReviewAi && !localTickets
    : n.reviewersAll ? canReviewAi : n.reviewers ? role === 'agent' && canReviewAi
    : n.id === 'myResponseTimes' ? role === 'agent' && !canReviewAi
    : n.id === 'profile' ? role === 'agent' : false);
  const sl = (cls: string) => (slim ? cls : '');

  return (
    <div key={market} className="min-h-screen flex bg-app">
      {/* Sidebar */}
      {menuOpen && <div className="fixed inset-0 z-30 bg-slate-900/40 md:hidden" onClick={() => setMenuOpen(false)} />}
      {/* Desktop: LiveChat-style slim icon rail when minimized, full labels when maximized;
          the mobile drawer always shows full labels. `sl()` adds a class only in slim mode. */}
      <aside className={`w-64 ${sl('md:w-[76px]')} shrink-0 border-r border-line bg-white flex flex-col h-screen top-0 z-40 fixed md:sticky transition-[transform,width] duration-200 ${menuOpen ? 'translate-x-0' : '-translate-x-full'} md:translate-x-0`}>
        <div className={`px-5 ${sl('md:px-0 md:justify-center')} h-16 flex items-center gap-2.5 border-b border-line`} title="AI Chat Bot Optimark">
          <div className="w-8 h-8 shrink-0 rounded-md bg-slate-900 flex items-center justify-center text-white text-[13px] font-semibold">O</div>
          <div className={`min-w-0 ${sl('md:hidden')}`}>
            <div className="text-sm font-semibold text-slate-900 leading-tight">AI Chat Bot Optimark</div>
            {role !== 'agent' && markets.length > 1 && <MarketSwitcher variant="sidebar" value={market} markets={markets} onChange={switchMarket} />}
          </div>
        </div>
        <nav className={`flex-1 min-h-0 overflow-y-auto p-3 ${sl('md:px-1.5 md:py-2 md:space-y-1')} space-y-0.5`}>
          {nav.map((n) => {
            const active = n.id === 'reports' ? inReports : view === n.id;
            return (
              <React.Fragment key={n.id}>
              <button onClick={() => { setView(n.id === 'reports' && !sees('reports') ? reportPages[0]!.id : n.id); if (n.id === 'reports') setReportsOpen((open) => !open); else setMenuOpen(false); }} title={n.label}
                className={`group w-full flex items-center gap-2.5 px-2.5 py-2 rounded-md text-[13.5px] font-medium transition-colors duration-150 ${sl('md:flex-col md:gap-1 md:px-1 md:py-2 md:text-[10.5px] md:leading-tight')} ${
                  active
                    ? 'bg-indigo-50 text-indigo-700'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}>
                <span className={`w-5 h-5 shrink-0 flex items-center justify-center ${active ? 'text-indigo-600' : 'text-slate-400 group-hover:text-slate-600'}`}><Icon name={n.icon} /></span>
                <span className={`flex-1 text-left truncate ${sl('md:flex-none md:text-center md:w-full')}`}>{n.label}</span>
                {n.id === 'reports' && <span className={`text-xs transition-transform ${reportsOpen ? 'rotate-90' : ''} ${sl('md:hidden')}`}>›</span>}
              </button>
              {/* Reports sub-menu inline (mobile drawer, or desktop maximized). Minimized desktop shows it as a second column. */}
              {n.id === 'reports' && reportsOpen && (
                <div className={`ml-5 pl-3 border-l border-slate-200 space-y-0.5 py-1 ${sl('md:hidden')}`}>
                  <ReportMenu view={view} section={reportSection} showReports={sees('reports')} pages={reportPages}
                    onPick={(id) => { setView('reports'); setReportSection(id); setMenuOpen(false); }} onPage={(id) => { setView(id); setMenuOpen(false); }} />
                </div>
              )}
              </React.Fragment>
            );
          })}
        </nav>
        <button onClick={toggleSlim} title={slim ? 'Maximize menu' : 'Minimize menu'} aria-label={slim ? 'Maximize menu' : 'Minimize menu'}
          className={`hidden md:flex items-center gap-2 mx-3 mb-2 px-2.5 py-2 rounded-md text-xs font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-900 transition-colors ${sl('md:mx-1.5 md:justify-center md:px-1')}`}>
          <Icon name={slim ? 'chevronsRight' : 'chevronsLeft'} size={16} />
          {!slim && <span>Minimize menu</span>}
        </button>
        <ProfileMenu username={username} role={role} slim={slim}
          onOpenView={(v) => { setView(v); setMenuOpen(false); }}
          onLoggedOut={() => { setMenuOpen(false); setAuthed(false); }} />
      </aside>
      {/* Desktop: Reports sub-menu as a narrow second column, like LiveChat's Reports section. */}
      {inReports && slim && (
        <aside className="hidden md:flex w-52 shrink-0 flex-col border-r border-line bg-white/60 h-screen sticky top-0 z-10">
          <div className="h-16 px-4 flex items-center border-b border-line text-sm font-semibold text-slate-900">Reports</div>
          <nav className="flex-1 min-h-0 overflow-y-auto p-2 space-y-0.5">
            <ReportMenu view={view} section={reportSection} showReports={sees('reports')} pages={reportPages}
              onPick={(id) => { setView('reports'); setReportSection(id); }} onPage={(id) => setView(id)} />
          </nav>
        </aside>
      )}

      {/* Main */}
      <main className="flex-1 min-w-0">
        <header className="h-16 bg-white border-b border-line flex items-center gap-3 px-3 md:px-6 justify-between sticky top-0 z-20">
          <button onClick={() => setMenuOpen(true)} className="md:hidden shrink-0 w-9 h-9 rounded-md border border-line bg-white text-slate-700 flex items-center justify-center" aria-label="Menu"><Icon name="menu" /></button>
          <div className="min-w-0 flex-1">
            <h1 className="text-base font-semibold text-slate-900 capitalize leading-tight flex items-center gap-1.5">
              {viewTitle(view)}
            </h1>
            <p className="text-[11px] text-slate-400 truncate">{viewSubtitle(view)}</p>
          </div>
          <div className="flex items-center gap-2.5 text-xs">
            {/* "● Agent Live N" — replaces the plain "Live" badge (owner mockup 2026-10-03). */}
            <AgentsOnlinePill variant="header" />
            <ReportTzSwitch view={view} />
            <SoundSettingsButton isOwner={role === 'owner'} />
            {role === 'agent' ? <span className="px-2.5 py-1.5 rounded-full bg-indigo-600 text-white font-semibold shadow-sm">{market}</span> : <MarketSwitcher variant="badge" value={market} markets={markets} onChange={switchMarket} />}
          </div>
        </header>
        <div className="p-3 md:p-6 lg:p-8 w-full">
          {view === 'overview' && sees('overview') && <Overview />}
          {/* Owner decision 2026-09-24: agents see chat content (their own + their team's unassigned chats) so they can read the AI conversation before handover. Set hideContent={role === 'agent'} to redact again. */}
          {view === 'traffic' && sees('traffic') && <Traffic canEdit={replies && edits('traffic')} hideContent={false} />}
          {view === 'archive' && sees('archive') && <Archive canEdit={replies && edits('archive')} />}
          {view === 'lineChat' && lineEnabled && sees('lineChat') && <LineChats canEdit={replies && edits('lineChat')} />}
          {view === 'aiCsReview' && canReviewAi && <AiCsReview />}
          {view === 'aiErrors' && <>
            {aiErrConv != null && <ConversationModal id={aiErrConv} canEdit={replies} onClose={() => setAiErrConv(null)} />}
            <AiErrorsReport onOpen={setAiErrConv} />
          </>}
          {view === 'responseTimes' && role === 'agent' && canReviewAi && <ResponseTimesReport />}
          {view === 'myResponseTimes' && role === 'agent' && <MyResponseTimes />}
          {view === 'conversations' && sees('conversations') && <Conversations canEdit={replies && edits('conversations')} />}
          {view === 'profile' && role === 'agent' && <AgentProfile />}
          {view === 'reports' && sees('reports') && <Reports canEdit={edits('reports') && replies} section={reportSection} />}
          {view === 'health' && sees('health') && <Health canEdit={edits('health')} />}
          {view === 'knowledgeBase' && sees('knowledgeBase') && <KnowledgeBase canEdit={edits('knowledgeBase')} />}
          {view === 'team' && sees('team') && <Team />}
          {view === 'canned' && sees('canned') && <CannedResponsesManager canDelete={edits('canned') && canEdit} />}
          {view === 'markets' && sees('markets') && <Markets isOwner={role === 'owner'} active={market} onSwitch={switchMarket} onChanged={reloadMarkets} />}
          {view === 'feedback' && sees('feedback') && <Feedback />}
          {view === 'settings' && sees('settings') && <Settings canEdit={edits('settings')} />}
          {view === 'users' && role === 'owner' && <UsersAndRoles />}
          {view === 'agentLog' && sees('agentLog') && <AgentLog />}
          {view === 'tickets' && canReviewAi && !localTickets && <TicketsPage canEdit={replies} />}
          {view === 'supportTickets' && sees('supportTickets') && <SupportTicketsPage canEdit={edits('supportTickets')} canManage={canEdit} />}
          {view === 'contacts' && sees('contacts') && <ContactList canEdit={replies} />}
          {view === 'leads' && sees('leads') && <LeadsPage canEdit={edits('leads')} canExport={!!acts.export} />}
          {view === 'shop' && shopAllowed && sees('shop') && <ShopPage canEdit={edits('shop')} canHandle={!!acts.handle_orders} />}
          {view === 'campaigns' && sees('campaigns') && <CampaignsPage canEdit={edits('campaigns')} canReview={!!acts.review_claims} />}
        </div>
      </main>
      {(edits('knowledgeBase') || edits('settings')) && <TestConsole />}
      {username && <HandoffDock canEdit={replies} isAgent={role === 'agent'} />}
      <ToastHost />
      <DialogHost />
      <KbDuplicateHost />
      {role === 'agent' && <AgentHeartbeat />}
      {role === 'owner' && <AgentIdleAlerts />}
      {username && role !== 'agent' && <TrafficAlerts user={username} />}
      {role === 'agent' && <AgentAssignedAlerts user={username} />}
      <ChatFromLink canEdit={replies} />
      <SoundUnlockBanner />
    </div>
  );
}

// A chat link (/?chat=<id>, owner 2026-10-21) — opened from the address bar or
// a link in an internal note — shows that chat over the current page.
function ChatFromLink({ canEdit }: { canEdit: boolean }) {
  const [id, setId] = useState<number | null>(null);
  useEffect(() => {
    const fromUrl = () => { const n = Number(new URLSearchParams(window.location.search).get('chat')); setId(Number.isInteger(n) && n > 0 ? n : null); };
    fromUrl();
    const onOpen = (e: Event) => setId((e as CustomEvent<{ id: number }>).detail.id);
    window.addEventListener(OPEN_CHAT_EVENT, onOpen);
    window.addEventListener('popstate', fromUrl);
    return () => { window.removeEventListener(OPEN_CHAT_EVENT, onOpen); window.removeEventListener('popstate', fromUrl); };
  }, []);
  if (id == null) return null;
  const close = () => { window.history.replaceState(null, '', window.location.pathname); setId(null); };
  return <ConversationModal key={id} id={id} canEdit={canEdit} onClose={close} />;
}

function ReportMenu({ view, section, onPick, onPage, showReports, pages }: { view: View; section: ReportSection; onPick: (id: ReportSection) => void; onPage: (id: View) => void; showReports: boolean; pages: typeof REPORT_PAGES }) {
  return (
    <>
      {showReports && REPORT_MENU.map((item) => (
        <button key={item.id} onClick={() => onPick(item.id)}
          className={`w-full flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] transition ${view === 'reports' && section === item.id ? 'bg-indigo-50 text-indigo-700 font-semibold' : 'text-slate-500 hover:bg-slate-100 hover:text-slate-800'}`}>
          <span className="flex-1">{item.label}</span>
          {item.badge && <span className="rounded-full bg-red-500 px-1.5 py-0.5 text-[10px] font-bold text-white">{item.badge}</span>}
        </button>
      ))}
      {pages.map((p) => (
        <button key={p.id} onClick={() => onPage(p.id)}
          className={`w-full flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] transition ${view === p.id ? 'bg-indigo-50 text-indigo-700 font-semibold' : 'text-slate-500 hover:bg-slate-100 hover:text-slate-800'}`}>
          <span className="flex-1">{p.label}</span>
        </button>
      ))}
    </>
  );
}

function viewTitle(v: View): string {
  return ({
    overview: 'Overview',
    traffic: 'Traffic',
    archive: 'Archive',
    lineChat: 'LINE Chat',
    aiErrors: 'AI errors',
    aiCsReview: 'AI CS Review',
    responseTimes: 'Chat response times',
    myResponseTimes: 'My response times',
    conversations: 'Conversations',
    profile: 'My profile',
    reports: 'Reports',
    health: 'Health',
    knowledgeBase: 'Knowledge Base',
    team: 'Team',
    canned: 'Canned Responses',
    markets: 'Market',
    feedback: 'Customer Feedback',
    settings: 'Settings',
    users: 'Users',
    agentLog: 'Agent Log',
    tickets: 'Ticket Number',
    supportTickets: 'Ticket Support',
    contacts: 'Contact List',
  } as Record<View, string>)[v];
}

function viewSubtitle(v: View): string {
  return ({
    overview: 'Headline KPIs and live capacity',
    traffic: 'See who is still with the chatbot, waiting, or with a human',
    archive: 'Finished chats — filter by company, date, category and channel',
    lineChat: 'Everyone who used this market\'s LINE accounts — their latest chat, status and agent',
    aiErrors: 'Chats marked as AI CS errors — open one to check it',
    aiCsReview: 'Review completed AI conversations',
    responseTimes: 'Response times and chats per hour · report time zone (top right)',
    myResponseTimes: 'Your own FRT, response times and missed chats · report time zone (top right)',
    conversations: 'Chats handed off from the AI — reply as a human agent',
    profile: 'Update your name, avatar, and chat availability',
    reports: 'AI-CS performance analytics',
    health: 'Live system health & scaling',
    knowledgeBase: 'Upload, review, and train the AI from one place',
    team: 'Agents, per-brand chatbot status, and groups',
    markets: 'Markets and their companies — add a market, add its companies, get each chat URL',
    feedback: 'Post-chat survey ratings from customers',
    settings: 'Tune persona, go-live & capacity',
    users: 'Manage console access',
    agentLog: 'Who is logged in, on the dashboard, idle or ready for chats',
    tickets: 'Tickets the AI raised, linked to their chats — live status for follow-up',
    supportTickets: 'Tiket dari chat ke tim support — status, group & assignee',
    contacts: 'Members CS recorded — search a username to trace their chat history',
  } as Record<View, string>)[v];
}

function Login({ onOk }: { onOk: (role: Role, user: string) => void | Promise<void> }) {
  const [user, setUser] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setErr(''); setBusy(true);
    const r = await api.login(user, password).catch(() => ({ ok: false } as any));
    setBusy(false);
    if (r.ok) onOk(r.role ?? 'viewer', user);
    else setErr('Invalid credentials');
  };
  return (
    <div className="min-h-screen flex items-center justify-center bg-app px-4">
      <form onSubmit={submit} className="w-full max-w-sm rounded-xl bg-white border border-line shadow-card p-7 space-y-4">
        <div className="text-center mb-1">
          <div className="w-11 h-11 mx-auto rounded-lg bg-slate-900 flex items-center justify-center text-white text-base font-semibold mb-3">O</div>
          <div className="text-lg font-semibold text-slate-900">AI Chat Bot Optimark</div>
          <div className="text-xs text-slate-400">Sign in to your workspace</div>
        </div>
        <div>
          <label className="text-xs font-medium text-slate-500 block mb-1">Username</label>
          <input value={user} onChange={(e) => setUser(e.target.value)} placeholder="you@company" autoFocus className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-sm text-slate-900" />
        </div>
        <div>
          <label className="text-xs font-medium text-slate-500 block mb-1">Password</label>
          <input value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••••••" type="password" className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-sm text-slate-900" />
        </div>
        <button disabled={busy} type="submit" className="w-full bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg py-2.5 text-sm font-semibold shadow-sm disabled:opacity-50 transition">{busy ? 'Signing in…' : 'Sign in'}</button>
        {err && <p className="text-red-500 text-sm text-center">{err}</p>}
      </form>
    </div>
  );
}

/** Report time zone (ReqAI TKT-0959): GMT+8 (default) or GMT+7 like Sentry AI —
 *  every report and the times shown follow it; the page reloads to refetch. */
const TZ_RETURN_KEY = 'aics.tzReturnView';
function ReportTzSwitch({ view }: { view: string }) {
  const [tz, setTz] = useState<ReportTzLabel>('GMT+8');
  useEffect(() => { setTz(getReportTz()); }, []);
  return (
    <label className="hidden sm:flex items-center gap-1 text-[11px] text-slate-500" title="Time zone for every report and the times shown (GMT+7 = same as Sentry AI)">
      <span>Time zone</span>
      <select value={tz} onChange={(e) => { const v = e.target.value as ReportTzLabel; setReportTzChoice(v); setTz(v); try { sessionStorage.setItem(TZ_RETURN_KEY, view); } catch { /* storage blocked */ } window.location.reload(); }}
        className="rounded-md border border-slate-300 bg-white px-1.5 py-0.5 text-[11px] font-semibold text-slate-700">
        <option value="GMT+8">GMT+8</option>
        <option value="GMT+7">GMT+7</option>
      </select>
    </label>
  );
}
