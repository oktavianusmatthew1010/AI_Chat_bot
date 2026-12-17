import { normalizeQuestion } from '../../retrieval/faq.js';

const BALANCE = 'Berapa Saldo Virtual yang diberikan?';
const APPEAL = 'Bisakah mengajukan keberatan atas hasil kompetisi?';
const REGISTER = 'Bagaimana cara mendaftar?';
const PRIZES = 'Apa hadiah untuk Top 3 Kompetisi Bulanan?';
/** "hadiah kompetisi" names no stage → the approved answers of all three, in order (QA CLI-061 / ADMWA-017). */
const ALL_PRIZES = ['Apa hadiah untuk Top 5 Babak Mingguan?', PRIZES, 'Apa hadiah untuk Top 3 Babak Final?'];

export interface JavaFaqVariant { question: string; lang: 'id' | 'en'; all?: readonly string[] }
const variants = new Map<string, JavaFaqVariant>();
for (const [question, id, en] of [
  [BALANCE, [BALANCE, 'saldo virtualnya dapat berapa ya', 'berapa saldo virtual yang saya dapat'], ['how much virtual balance is provided', 'how much virtual balance do i get', 'how much virtual balance is given']],
  [APPEAL, [APPEAL, 'bolehkah mengajukan keberatan atas hasil kompetisi'], ['can i file an objection to the competition results', 'can i file an objection against the competition results', 'how can i appeal the competition results']],
  [PRIZES, [PRIZES], ['what are the prizes for the top 3 in the monthly competition']],
] as const) {
  for (const text of id) variants.set(normalizeQuestion(text), { question, lang: 'id' });
  for (const text of en) variants.set(normalizeQuestion(text), { question, lang: 'en' });
}

// Short paraphrases. GUARD (rule 4c): the WHOLE message must match, so a real
// dispute ("… competition result? You changed my score") or a question naming a
// stage keeps the normal route (risk gate, similarity). False trigger: none
// known. Bypass: faq_fast_enabled=false.
const COMP = String.raw`(?:(?:trading )?(?:kompetisi|competition|lomba)|(?:java|javafx) trading competition|kompetisi trading|kompetisi (?:java|javafx))(?:nya)?`;
const patterns: Array<[RegExp, JavaFaqVariant]> = [
  [new RegExp(String.raw`^(?:(?:apa(?: saja| aja)?|info|berapa|mau tanya|tanya) )*(?:hadiah|hadiahnya)(?: (?:untuk|dari|pemenang|juara))* ${COMP}(?: (?:apa|apa saja|apa aja|berapa|ya|kak|min|dong))*$`), { question: PRIZES, lang: 'id', all: ALL_PRIZES }],
  [new RegExp(String.raw`^what (?:are|is) the prizes?(?: (?:for|of|in))? (?:the )?${COMP}$`), { question: PRIZES, lang: 'en', all: ALL_PRIZES }],
  [new RegExp(String.raw`^(?:(?:bagaimana|gimana|gmn|kak|min|mau tanya|tanya) )*(?:cara|caranya) (?:daftar|mendaftar|ikut|mengikuti|ikutan|gabung|bergabung|pendaftaran)(?: (?:di|ke|untuk|dalam))* ?${COMP}(?: (?:ya|kak|min|dong|gimana|bagaimana))*$`), { question: REGISTER, lang: 'id' }],
  [new RegExp(String.raw`^how (?:do i|can i|to) (?:register|sign up|join|enter|participate)(?: (?:for|in))? (?:the |this )?${COMP}$`), { question: REGISTER, lang: 'en' }],
  [new RegExp(String.raw`^how much virtual balance (?:do i get|is (?:provided|given)|will i get)(?: (?:for|in) (?:the )?${COMP})?$`), { question: BALANCE, lang: 'en' }],
  [new RegExp(String.raw`^(?:can|may|could|how (?:can|do)) i (?:file|submit|raise|make|lodge) an? (?:objection|appeal)(?: (?:to|against|about|on|for))? (?:the )?(?:results? of the competition|${COMP} results?)$`), { question: APPEAL, lang: 'en' }],
];

export function javaFaqQuestion(market: string, text: string): JavaFaqVariant | undefined {
  if (market !== 'JAVA' && market !== 'JAVAFX') return undefined;
  const q = normalizeQuestion(text);
  return variants.get(q) ?? patterns.find(([re]) => re.test(q))?.[1];
}

export function isCompetitionAppealPolicy(question: string): boolean {
  return question === APPEAL;
}
