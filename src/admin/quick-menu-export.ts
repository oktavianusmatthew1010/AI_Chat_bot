// Team > Suggested Services → "Export Excel" (owner 2026-12-14): every menu of
// a market (the market menu + each brand's own copy) as one row per button,
// with empty review columns, so the menu can be reviewed outside the dashboard.
import { db } from '../db/pool.js';
import { getMenuConfig } from '../lib/quick-menu-store.js';
import type { MenuNode } from '../lib/quick-menu.js';

export interface MenuExportRow {
  menu: string; source: string; no: number; topic: string; subTopic: string; button: string; question: string; icon: string; savedBy: string; savedAt: string;
}

/** One row per leaf button; a category's own label fills Topic / Sub-topic. */
export function flattenMenu(tree: MenuNode[], menu: string, source: string, savedBy = '', savedAt = ''): MenuExportRow[] {
  const out: MenuExportRow[] = [];
  const walk = (nodes: MenuNode[], path: string[], icon: string): void => {
    for (const n of nodes) {
      const ic = path.length ? icon : (n.icon ?? '');
      if (n.subs?.length) { walk(n.subs, [...path, n.label], ic); continue; }
      out.push({ menu, source, no: out.length + 1, topic: path[0] ?? n.label, subTopic: path[1] ?? '', button: n.label, question: n.text ?? '', icon: ic, savedBy, savedAt });
    }
  };
  walk(tree, [], '');
  return out;
}

const SOURCE_LABEL: Record<string, string> = { market: 'Menu market', brand: 'Menu brand sendiri', builtin: 'Menu bawaan', none: 'Belum ada menu' };

export async function quickMenuExportRows(market: string): Promise<MenuExportRow[]> {
  const code = market.toUpperCase();
  const base = await getMenuConfig(code, null);
  if ('error' in base) throw new Error(base.error);
  const rows = flattenMenu(base.tree, `${code} — semua brand`, SOURCE_LABEL[base.source] ?? base.source, base.updatedBy ?? '', base.updatedAt ?? '');
  for (const brand of base.customised) {
    const c = await getMenuConfig(code, brand);
    if ('error' in c) continue;
    rows.push(...flattenMenu(c.tree, brand, SOURCE_LABEL[c.source] ?? c.source, c.updatedBy ?? '', c.updatedAt ?? ''));
  }
  return rows;
}

export async function quickMenuExportXlsx(market: string): Promise<Buffer> {
  const XLSX = await import('xlsx');
  const rows = await quickMenuExportRows(market);
  const brands = (await (await db()).query<{ n: number }>(
    'SELECT count(*)::int n FROM companies c JOIN markets m ON m.id = c.market_id WHERE upper(m.code) = upper($1)', [market])).rows[0]?.n ?? 0;
  const wb = XLSX.utils.book_new();
  const head = ['Menu', 'Sumber', 'No.', 'Topik', 'Sub-topik', 'Tombol (label)', 'Pertanyaan yang dikirim ke AI', 'Ikon', 'Disimpan oleh', 'Disimpan pada', 'Review (OK / Ubah / Hapus)', 'Catatan review'];
  const ws = XLSX.utils.aoa_to_sheet([head, ...rows.map((r) => [r.menu, r.source, r.no, r.topic, r.subTopic, r.button, r.question, r.icon, r.savedBy, r.savedAt ? r.savedAt.slice(0, 16).replace('T', ' ') : '', '', ''])]);
  ws['!cols'] = [24, 18, 5, 22, 22, 28, 60, 6, 16, 17, 24, 40].map((wch) => ({ wch }));
  ws['!autofilter'] = { ref: `A1:L${rows.length + 1}` };
  XLSX.utils.book_append_sheet(wb, ws, 'Suggested Services');
  const menus = [...new Set(rows.map((r) => r.menu))];
  const summary = XLSX.utils.aoa_to_sheet([
    ['Market', market.toUpperCase()],
    ['Diekspor', new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC'],
    ['Jumlah menu', menus.length],
    ['Jumlah tombol', rows.length],
    ['Brand di market ini', brands],
    ['Brand tanpa menu sendiri', 'memakai menu market (baris pertama)'],
    [],
    ['Menu', 'Topik', 'Tombol'],
    ...menus.map((m) => [m, new Set(rows.filter((r) => r.menu === m).map((r) => r.topic)).size, rows.filter((r) => r.menu === m).length]),
  ]);
  summary['!cols'] = [{ wch: 28 }, { wch: 36 }, { wch: 10 }];
  XLSX.utils.book_append_sheet(wb, summary, 'Ringkasan');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}
