import { normalizeQuestion } from '../../retrieval/faq.js';

const BALANCE = 'Berapa Saldo Virtual yang diberikan?';
const APPEAL = 'Bisakah mengajukan keberatan atas hasil kompetisi?';
const PRIZES = 'Apa hadiah untuk Top 3 Kompetisi Bulanan?';

const variants = new Map<string, { question: string; lang: 'id' | 'en' }>();
for (const [question, id, en] of [
  [BALANCE, [BALANCE, 'saldo virtualnya dapat berapa ya', 'berapa saldo virtual yang saya dapat'], ['how much virtual balance is provided', 'how much virtual balance do i get', 'how much virtual balance is given']],
  [APPEAL, [APPEAL, 'bolehkah mengajukan keberatan atas hasil kompetisi'], ['can i file an objection to the competition results', 'can i file an objection against the competition results', 'how can i appeal the competition results']],
  [PRIZES, [PRIZES, 'hadiah kompetisi apa', 'apa hadiah kompetisinya'], ['what are the prizes for the top 3 in the monthly competition']],
] as const) {
  for (const text of id) variants.set(normalizeQuestion(text), { question, lang: 'id' });
  for (const text of en) variants.set(normalizeQuestion(text), { question, lang: 'en' });
}

export function javaFaqQuestion(market: string, text: string) {
  if (market !== 'JAVA' && market !== 'JAVAFX') return undefined;
  return variants.get(normalizeQuestion(text));
}

export function isCompetitionAppealPolicy(question: string): boolean {
  return question === APPEAL;
}
