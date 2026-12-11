const fs = require('fs');
const path = require('path');
const XLSX = require('xlsx');

const input = path.join('docs', 'C9 PHP General Template.xlsx');
const output = path.join('docs', 'c9-all-reply-templates.md');

function clean(value) {
  return String(value ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function slugText(value) {
  return clean(value).replace(/\s+/g, ' ');
}

function looksLikeTemplate(text) {
  if (text.length < 12) return false;
  if (/^#$/i.test(text)) return false;
  if (/^\[?\s*(auto\s*)?closed chat/i.test(text)) return false;
  if (/^sheet\d+$/i.test(text)) return false;
  if (/^(english|tagalog|basic|list)$/i.test(text)) return false;
  if (/^(type|issues|step\s*\d+|remarks?)$/i.test(text)) return false;
  const wordCount = (text.match(/[A-Za-zÀ-ž]+/g) || []).length;
  const hasSentencePunctuation = /[.!?。]|po\b|please\b|kindly\b|salamat\b|maaari\b|pak/i.test(text);
  return wordCount >= 4 && hasSentencePunctuation;
}

function languageFromSheet(sheetName) {
  if (/\b(TAG|Tagalog|Tag)\b|（TAG）|- TAG| TAG$/i.test(sheetName)) return 'Tagalog';
  if (/\b(ENG|English)\b|- ENG| ENG$/i.test(sheetName)) return 'English';
  return 'General';
}

function nearestLabel(rows, r, c, sheetName) {
  const candidates = [];
  const sameRow = rows[r] || [];
  for (let x = c + 1; x < Math.min(c + 5, sameRow.length); x++) {
    const v = slugText(sameRow[x]);
    if (v && v.length <= 90 && !looksLikeTemplate(v)) candidates.push(v);
  }
  for (let y = r - 1; y >= Math.max(0, r - 4); y--) {
    const v = slugText(rows[y]?.[c]);
    if (v && v.length <= 90 && !looksLikeTemplate(v)) candidates.push(v);
  }
  for (let y = r - 1; y >= Math.max(0, r - 4); y--) {
    for (let x = Math.max(0, c - 1); x <= Math.min(c + 1, (rows[y] || []).length - 1); x++) {
      const v = slugText(rows[y]?.[x]);
      if (v && v.length <= 90 && !looksLikeTemplate(v)) candidates.push(v);
    }
  }
  return candidates.find(Boolean) || sheetName;
}

function headingFor(sheetName, lang, label, text, index) {
  const base = label && label !== sheetName ? label : text.split('\n')[0];
  return `${sheetName} - ${lang} - ${base || `Template ${index}`}`
    .replace(/\s+/g, ' ')
    .slice(0, 140);
}

const wb = XLSX.readFile(input, { cellDates: false });
const seen = new Set();
const sections = [];

for (const sheetName of wb.SheetNames) {
  if (/^list$/i.test(sheetName)) continue;
  const ws = wb.Sheets[sheetName];
  if (!ws) continue;
  const rows = XLSX.utils.sheet_to_json(ws, { header: 1, blankrows: false, defval: '' });
  const lang = languageFromSheet(sheetName);
  let localCount = 0;

  rows.forEach((row, r) => {
    row.forEach((cell, c) => {
      const text = clean(cell);
      if (!looksLikeTemplate(text)) return;
      const normalized = text.toLowerCase().replace(/\s+/g, ' ');
      const key = `${lang}:${normalized}`;
      if (seen.has(key)) return;
      seen.add(key);
      localCount += 1;
      const label = nearestLabel(rows, r, c, sheetName);
      const heading = headingFor(sheetName, lang, label, text, localCount);
      sections.push(`# ${heading}\n\n${text}`);
    });
  });
}

const doc = [
  '# C9 PHP All Reply Templates',
  '',
  `Extracted from ${input}.`,
  '',
  `Total templates: ${sections.length}`,
  '',
  ...sections,
].join('\n');

fs.writeFileSync(output, doc, 'utf8');
console.log(JSON.stringify({ output, templates: sections.length, sheets: wb.SheetNames.length }, null, 2));
