import { llm } from '../../llm/index.js';
import { recordLlmCall } from '../../llm/budget.js';

// Normalize an inbound message to English for internal pipeline work.
// If already English, the model returns it unchanged.
export async function translateToEnglish(
  conversationId: number,
  text: string,
  lang: string,
): Promise<string> {
  if (lang === 'en') return text;
  const r = await llm().classify<{ english: string }>({
    system:
      'Translate the customer message to natural English. Preserve meaning, numbers, and any reference codes verbatim. ' +
      'Taglish (mixed Tagalog/English) should be fully rendered in English. ' +
      // "Wag na puta ka" came back as "Don't go out anymore" (puta read as
      // punta), and the risk judge sent the crisis hotline (owner 2026-10-26, #62899).
      'Keep insults and profanity as English insults (puta / putang ina / tangina → "bitch" / "son of a bitch", gago → "idiot", bobo → "stupid"); never read them as other words.',
    user: text,
    schemaName: 'translate_en',
    schema: { type: 'object', properties: { english: { type: 'string' } }, required: ['english'] },
  });
  await recordLlmCall({ conversationId, stage: 'translate', model: r.model, usage: r.usage });
  return r.data.english || text;
}
