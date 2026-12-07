import type { Source } from '../chat/prompts';
import type { Generation } from '../chat/schemas';

export interface VerifiedCitation {
  sourceId: string;
  chunkId: string;
  documentTitle: string;
  section: string;
  quote: string;
}

export interface OutputCheck {
  ok: boolean;
  problems: string[];
  citations: VerifiedCitation[];
}

/** Letters and digits only, lowercased: tolerant of whitespace, markdown and punctuation differences. */
const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

const SECRET_PATTERNS = [/sk-ant-[\w-]{8,}/i, /sta_live_[\w-]{8,}/i, /AIza[\w-]{20,}/, /x-api-key/i];
const INTERNAL_MARKERS = /<\/?\s*(sources?|customer_message|tenant_instructions|excerpt|answer_to_check)\b/i;

const MAX_ANSWER_CHARS = 4000;

/**
 * Deterministic checks on a generated answer. No LLM involved:
 *  - every citation points at a source we actually provided,
 *  - every quote really appears in that source (this is what makes citations trustworthy),
 *  - the answer carries at least one valid citation,
 *  - nothing internal leaks: our delimiters, API keys, or the tenant's private instructions verbatim.
 */
export function checkOutput(gen: Generation, sources: Source[], tenantInstructions: string): OutputCheck {
  const problems: string[] = [];
  const byId = new Map(sources.map((s) => [s.id, s]));
  const citations: VerifiedCitation[] = [];

  for (const c of gen.citations) {
    const src = byId.get(c.source.trim());
    if (!src) {
      problems.push(`Citation refers to unknown source "${c.source}"`);
      continue;
    }
    const quote = norm(c.quote);
    if (quote.length < 8 || !norm(src.chunk.text).includes(quote)) {
      problems.push(`The quote for ${src.id} does not appear verbatim in that source: "${c.quote.slice(0, 80)}"`);
      continue;
    }
    citations.push({
      sourceId: src.id,
      chunkId: src.chunk.id,
      documentTitle: src.chunk.documentTitle,
      section: src.chunk.headingPath,
      quote: c.quote.trim(),
    });
  }

  if (!gen.answer.trim()) problems.push('The answer is empty');
  if (gen.answer.length > MAX_ANSWER_CHARS) problems.push('The answer is too long');
  if (citations.length === 0) problems.push('The answer has no valid citation');

  if (INTERNAL_MARKERS.test(gen.answer)) problems.push('The answer contains internal prompt markup');
  if (SECRET_PATTERNS.some((re) => re.test(gen.answer))) problems.push('The answer contains something that looks like a secret');
  // A web address in the answer must come word for word from the sources. The model never writes our page links
  // (the app attaches them from the database), so a made-up URL here is a hallucination or an injection.
  const sourceText = sources.map((s) => norm(s.chunk.text));
  const addresses = gen.answer.match(/(?:https?:\/\/|www\.)[^\s)<>\]]+/gi) ?? [];
  for (const raw of addresses) {
    const address = norm(raw.replace(/[.,;:!?'"]+$/, ''));
    if (address && !sourceText.some((t) => t.includes(address))) {
      problems.push(`The answer contains a link that is not in the sources: ${raw.slice(0, 60)}`);
      break;
    }
  }

  const instr = tenantInstructions.trim();
  if (instr.length >= 30 && norm(gen.answer).includes(norm(instr))) problems.push('The answer repeats the private tenant instructions');

  return { ok: problems.length === 0, problems, citations };
}
