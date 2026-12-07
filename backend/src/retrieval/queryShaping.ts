/**
 * Two general-purpose corrections to what a customer typed, applied before searching. Neither is tied to a
 * particular question; both fix a property of every tenant's knowledge base:
 *
 *  1. Brand words carry no information. In a tenant's own KB nearly every page repeats the company or product
 *     name, so a query that is mostly that name matches the pages that repeat it most (case studies, landing
 *     pages) instead of the page that answers. `stripBrand` removes the name so the remaining words can steer a
 *     keyword search.
 *  2. Some questions are about the company itself, and those answers live on conventional pages (about, team,
 *     contact), not in whichever article uses the most similar words. `detectFacet` recognises those questions
 *     and names the page paths to look in.
 */

const SUFFIX_WORDS = new Set(['technologies', 'technology', 'tech', 'ltd', 'limited', 'inc', 'llc', 'pvt', 'private', 'solutions', 'corp', 'corporation', 'company', 'group', 'co']);
const TLD = '(?:\\.(?:ai|com|io|net|org|co|in|app|dev))?';
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The tenant's name as a customer might type it: spaced, joined or hyphenated, with or without a trailing domain ending. */
function brandPattern(name: string): RegExp | null {
  const words = name.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const core = words.filter((w) => !SUFFIX_WORDS.has(w));
  const variants = [words, core].filter((w) => w.length > 0 && w.join('').length >= 4);
  if (!variants.length) return null;
  const parts = [...new Set(variants.map((w) => w.map(escape).join('[\\s-]*')))];
  return new RegExp(`\\b(?:${parts.join('|')})${TLD}(?![\\p{L}\\p{N}])`, 'giu');
}

const STOP = new Set(['who', 'what', 'when', 'where', 'why', 'how', 'is', 'are', 'was', 'were', 'does', 'do', 'did', 'the', 'a', 'an', 'of', 'to', 'for', 'and', 'or', 'in', 'on', 'at', 'it', 'its', 'by', 'me', 'my', 'can', 'you', 'about', 'tell', 'with', 'this', 'that']);

/**
 * The question without the brand name, or null when removing it changes nothing or leaves nothing to search with.
 * "Who founded Acme Cloud?" -> "Who founded ?"  (kept: "founded" is a real search term)
 * "What is Acme Cloud?"     -> null             (only filler words are left)
 */
export function stripBrand(query: string, tenantName: string): string | null {
  const re = brandPattern(tenantName);
  if (!re) return null;
  const stripped = query.replace(re, ' ').replace(/\s+/g, ' ').trim();
  if (stripped === query.trim()) return null;
  const meaningful = (stripped.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter((w) => !STOP.has(w));
  return meaningful.length ? stripped : null;
}

export interface Facet {
  name: 'leadership' | 'contact' | 'about';
  /** Case-insensitive pattern matched against a page's address path. */
  pathPattern: string;
  /** Words added to the keyword search: the question's own word may not be the page's (founded vs Founder and CEO). */
  extraTerms: string;
}

const FACETS: { test: RegExp; facet: Facet }[] = [
  {
    test: /\b(who\s+(?:is|are|was|were)?\s*(?:the\s+)?(?:founded|founder|co-?founder|started|created|owns?|owned|runs?|leads?|behind|ceo|head|owner|md|director)|founders?|co-?founders?|ceo|chief executive|owner|leadership|management team|directors?|who\s+(?:founded|started|created|owns|runs|leads))\b/i,
    facet: { name: 'leadership', pathPattern: '/(about|team|leadership|people|company|who-we-are|our-story|management)', extraTerms: 'founder cofounder ceo leadership team about' },
  },
  {
    test: /\b(contact|phone number|email address|office address|headquarters|head office|where (?:are|is) (?:you|your|the office)|located|reach (?:you|us)|call you)\b/i,
    facet: { name: 'contact', pathPattern: '/(contact|location|office|about|support)', extraTerms: 'contact phone email address office location' },
  },
  {
    test: /\b(about (?:you|us|the company|your company)|who are you|what (?:is|are) your (?:mission|vision|values)|(?:company|our|your) (?:history|story|mission|vision|values)|since when|how long (?:have|has)|years of experience|established)\b/i,
    facet: { name: 'about', pathPattern: '/(about|company|who-we-are|our-story)', extraTerms: 'about company mission vision values history' },
  },
];

/** The company-facts facet this question belongs to, if any. */
export function detectFacet(query: string): Facet | null {
  for (const { test, facet } of FACETS) if (test.test(query)) return facet;
  return null;
}
