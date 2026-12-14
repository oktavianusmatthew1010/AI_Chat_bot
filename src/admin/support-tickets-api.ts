// Local support tickets API (owner 2026-12-06) — /admin/api/markets/:market/support-tickets…
// RBAC menu `supportTickets` (rbac.ts routeRule): GET needs view, changes need
// edit. Per-ticket scoping (agent sees own / group / assigned) lives in
// support-tickets.ts.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Session } from './auth.js';
import type { Viewer } from './support-tickets.js';

type Guard = (req: FastifyRequest, reply: FastifyReply) => Session | null;
type P = { market: string };
type PR = { market: string; ref: string };

const store = () => import('./support-tickets.js');
const viewer = (s: Session): Viewer => ({ role: s.role!, userId: s.userId ?? null, user: s.user ?? 'unknown' });

/** May this user raise a ticket from this chat? Owner / manager: any; agent: a chat they handle or supervise. */
async function chatAllowed(s: Session, market: string, convId: number): Promise<boolean> {
  if (s.role === 'owner' || s.role === 'manager') return true;
  if (s.role !== 'agent' || !s.userId) return false;
  const { agentOwnsConversation } = await import('./team.js');
  const sup = await import('./supervise.js');
  return (await agentOwnsConversation(s.userId, market, convId)) || (await sup.isSupervising(convId, s.userId));
}

const CREATE_MAX_FILE_BYTES = 25 * 1024 * 1024;

type Upload = { bytes: Buffer; mime: string; name: string };
/** Multipart: one JSON part named `field` + file parts. Images are fitted (≤ ~1 MB), PDFs checked. */
async function readMultipart(req: FastifyRequest, field: string): Promise<{ ok: true; input: any; files: Upload[] } | { ok: false; reason: string }> {
  let input: any = null;
  const uploads: Upload[] = [];
  const { MAX_FILES } = await store();
  const creating = field === 'ticket';
  if (req.isMultipart?.()) {
    try {
      const limits = creating ? { files: MAX_FILES, fileSize: CREATE_MAX_FILE_BYTES + 1 } : { files: MAX_FILES };
      for await (const part of req.parts({ limits })) {
        if (part.type === 'file') {
          const bytes = await part.toBuffer();
          if (creating && bytes.length > CREATE_MAX_FILE_BYTES) return { ok: false, reason: `${part.filename}: file melebihi 25 MB.` };
          uploads.push({ bytes, mime: part.mimetype, name: part.filename || 'file' });
        } else if (part.fieldname === field) input = JSON.parse(String(part.value ?? 'null'));
      }
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === 'FST_FILES_LIMIT') return { ok: false, reason: `Maksimal ${MAX_FILES} file.` };
      if (code === 'FST_REQ_FILE_TOO_LARGE') return { ok: false, reason: creating ? 'File terlalu besar (maks. 25 MB per file).' : 'File terlalu besar.' };
      return { ok: false, reason: 'Upload gagal dibaca.' };
    }
  } else input = req.body;
  const { toTicketImage } = await import('../lib/ticket-image.js');
  const files: Upload[] = [];
  for (const f of uploads) {
    if (f.mime === 'application/pdf') {
      if (f.bytes.subarray(0, 5).toString('latin1') !== '%PDF-') return { ok: false, reason: `${f.name}: PDF harus file PDF asli.` };
      if (!creating && f.bytes.length >= 5 * 1024 * 1024) return { ok: false, reason: `${f.name}: PDF harus di bawah 5 MB.` };
      files.push(f); continue;
    }
    if (!/^image\//.test(f.mime)) return { ok: false, reason: `${f.name}: hanya gambar dan PDF.` };
    const img = await toTicketImage({ bytes: f.bytes, mime: f.mime }, f.name);
    if (!img) return { ok: false, reason: `${f.name}: gambar tidak bisa diproses.` };
    files.push(img);
  }
  return { ok: true, input, files };
}

export function registerSupportTicketRoutes(app: FastifyInstance, requireAuth: Guard): void {
  const base = '/admin/api/markets/:market/support-tickets';

  // Form data: groups, agents per group, categories. `local` = this server
  // uses local tickets (no external ticketing API configured).
  app.get<{ Params: P }>(`${base}/meta`, async (req, reply) => {
    if (!requireAuth(req, reply)) return;
    const meta = await (await store()).supportTicketMeta(req.params.market);
    if (!meta) return reply.code(404).send({ ok: false, reason: 'unknown market' });
    const { ticketingConfigured } = await import('../connectors/ticketing/client.js');
    const { slaHours } = await store();
    return { ok: true, local: !ticketingConfigured(), sla: await slaHours(req.params.market), ...meta };
  });

  // SLA hours per priority (Settings › Ticket Support). Owner / manager only.
  app.put<{ Params: P; Body: unknown }>(`${base}/sla`, async (req, reply) => {
    const s = requireAuth(req, reply); if (!s) return;
    if (s.role !== 'owner' && s.role !== 'manager') return reply.code(403).send({ ok: false, reason: 'Hanya owner / manager.' });
    const { sanitizeSla, SLA_CONFIG_KEY } = await store();
    const v = sanitizeSla(req.body);
    if (typeof v === 'string') return reply.code(400).send({ ok: false, reason: v });
    const { setConfig } = await import('../config/store.js');
    await setConfig(req.params.market, SLA_CONFIG_KEY, v, s.user ?? 'unknown');
    return { ok: true, sla: v };
  });

  // Prefill from a chat: the customer's username and images.
  app.get<{ Params: { market: string; id: string } }>(`${base}/prefill/:id`, async (req, reply) => {
    const s = requireAuth(req, reply); if (!s) return;
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return reply.code(400).send({ ok: false, reason: 'bad chat' });
    if (!(await chatAllowed(s, req.params.market, id))) return reply.code(403).send({ ok: false, reason: 'not your chat' });
    const { ticketFormPrefill } = await import('./ticket-create.js');
    const f = await ticketFormPrefill(req.params.market, id);
    if (!f) return reply.code(404).send({ ok: false, reason: 'chat not found' });
    return { ok: true, customer: f.username, images: f.images };
  });

  app.get<{ Params: P; Querystring: { status?: string; groupId?: string; mine?: string; q?: string; conversationId?: string; overdue?: string } }>(base, async (req, reply) => {
    const s = requireAuth(req, reply); if (!s) return;
    const q = req.query;
    const list = await (await store()).listSupportTickets(req.params.market, viewer(s), {
      status: q.status || undefined, groupId: Number(q.groupId) || undefined, mine: q.mine === '1',
      q: (q.q ?? '').trim().slice(0, 60) || undefined, conversationId: Number(q.conversationId) || undefined, overdue: q.overdue === '1',
    });
    return list ? { ok: true, tickets: list } : reply.code(404).send({ ok: false, reason: 'unknown market' });
  });

  // Multipart: part "ticket" = JSON CreateInput, file parts = uploads (images / PDF).
  // Without conversationId: a ticket raised from the Ticket Support page (owner 2026-12-07).
  app.post<{ Params: P }>(base, async (req, reply) => {
    const s = requireAuth(req, reply); if (!s) return;
    if (s.role === 'viewer') return reply.code(403).send({ ok: false, reason: 'forbidden' });
    const mp = await readMultipart(req, 'ticket');
    if (!mp.ok) return reply.code(400).send({ ok: false, reason: mp.reason });
    const input = mp.input; const ready = mp.files;
    if (!input || typeof input !== 'object') return reply.code(400).send({ ok: false, reason: 'Isi form tiket.' });
    const { MAX_FILES, createSupportTicket } = await store();
    const convId = input.conversationId == null || input.conversationId === '' ? null : Number(input.conversationId);
    if (convId != null) {
      if (!Number.isInteger(convId) || convId <= 0) return reply.code(400).send({ ok: false, reason: 'bad chat' });
      if (!(await chatAllowed(s, req.params.market, convId))) return reply.code(403).send({ ok: false, reason: 'Chat ini bukan chat Anda.' });
    }
    const r = await createSupportTicket(req.params.market, {
      title: String(input.title ?? ''), category: String(input.category ?? ''), priority: String(input.priority ?? 'normal'),
      description: String(input.description ?? ''), customer: input.customer == null ? null : String(input.customer),
      groupId: Number(input.groupId), assigneeId: input.assigneeId == null || input.assigneeId === '' ? null : Number(input.assigneeId),
      conversationId: convId, notifyCustomer: input.notifyCustomer !== false,
      chatImages: Array.isArray(input.chatImages) ? input.chatImages.slice(0, MAX_FILES).map((x: any) => ({ messageId: Number(x?.messageId), index: Number(x?.index) || 0 })).filter((x: any) => Number.isInteger(x.messageId)) : [],
    }, ready, viewer(s));
    return r.ok ? r : reply.code(r.code).send({ ok: false, reason: r.reason });
  });

  app.get<{ Params: PR }>(`${base}/:ref`, async (req, reply) => {
    const s = requireAuth(req, reply); if (!s) return;
    const t = await (await store()).getSupportTicket(req.params.market, req.params.ref, viewer(s));
    if (t === 'forbidden') return reply.code(403).send({ ok: false, reason: 'forbidden' });
    if (!t) return reply.code(404).send({ ok: false, reason: 'Tiket tidak ditemukan.' });
    return { ok: true, ticket: t };
  });

  app.get<{ Params: PR & { fileId: string } }>(`${base}/:ref/files/:fileId`, async (req, reply) => {
    const s = requireAuth(req, reply); if (!s) return;
    const f = await (await store()).getSupportTicketFile(req.params.market, req.params.ref, Number(req.params.fileId), viewer(s));
    if (f === 'forbidden') return reply.code(403).send({ ok: false, reason: 'forbidden' });
    if (!f) return reply.code(404).send({ ok: false, reason: 'not found' });
    const safe = f.name.replace(/[^\w.\- ]+/g, '_');
    return reply.header('Content-Type', f.mime).header('Content-Disposition', `inline; filename="${safe}"`)
      .header('X-Content-Type-Options', 'nosniff').header('Content-Security-Policy', 'sandbox').header('Cache-Control', 'private, max-age=300').send(f.bytes);
  });

  // Internal comment (+ files). Multipart: part "comment" = {"body": "..."}.
  app.post<{ Params: PR }>(`${base}/:ref/comments`, async (req, reply) => {
    const s = requireAuth(req, reply); if (!s) return;
    if (s.role === 'viewer') return reply.code(403).send({ ok: false, reason: 'forbidden' });
    const mp = await readMultipart(req, 'comment');
    if (!mp.ok) return reply.code(400).send({ ok: false, reason: mp.reason });
    const r = await (await store()).addSupportTicketComment(req.params.market, req.params.ref, String(mp.input?.body ?? ''), mp.files, viewer(s));
    return r.ok ? r : reply.code(r.code).send({ ok: false, reason: r.reason });
  });

  app.patch<{ Params: PR; Body: { status?: string; assigneeId?: number | null; groupId?: number; priority?: string } }>(`${base}/:ref`, async (req, reply) => {
    const s = requireAuth(req, reply); if (!s) return;
    const b = req.body ?? {};
    const r = await (await store()).updateSupportTicket(req.params.market, req.params.ref, {
      status: b.status === undefined ? undefined : String(b.status),
      assigneeId: b.assigneeId === undefined ? undefined : b.assigneeId === null ? null : Number(b.assigneeId),
      groupId: b.groupId === undefined ? undefined : Number(b.groupId),
      priority: b.priority === undefined ? undefined : String(b.priority),
    }, viewer(s));
    return r.ok ? r : reply.code(r.code).send({ ok: false, reason: r.reason });
  });
}
