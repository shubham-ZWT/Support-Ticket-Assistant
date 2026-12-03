import { z } from 'zod';

const emailSchema = z.string().trim().max(254).email();

/** A syntactically valid address, lower-cased, or null. Rejects anything with whitespace or control characters. */
export function parseEmail(input: string): string | null {
  const r = emailSchema.safeParse(input);
  return r.success && !/[\s<>,;"]/.test(r.data) ? r.data.toLowerCase() : null;
}

/** The first valid address found in free text, for visitors who type their email into the chat. */
export function extractEmail(text: string): string | null {
  for (const m of text.matchAll(/[^\s<>()[\],;:"']+@[^\s<>()[\],;:"']+\.[^\s<>()[\],;:"']+/g)) {
    const candidate = parseEmail(m[0].replace(/[.!?]+$/, ''));
    if (candidate) return candidate;
  }
  return null;
}

/** True when the message is just an email address (so it is contact details, not a new question). */
export function isOnlyEmail(text: string): boolean {
  const email = extractEmail(text);
  if (!email) return false;
  const rest = text.toLowerCase().replace(email, '').replace(/\b(my|e-?mail|address|is|it'?s|reach me at|contact me at|at)\b/g, '');
  return !/[a-z0-9]/.test(rest);
}

/** jane.doe@example.com becomes j***@example.com, for messages shown back to the visitor and for logs. */
export function maskEmail(email: string): string {
  const [local = '', domain = ''] = email.split('@');
  return `${local.slice(0, 1)}***@${domain}`;
}

/** Free-text name: control characters removed, collapsed whitespace, bounded. Empty becomes null. */
export function cleanName(name: string | undefined | null): string | null {
  const n = (name ?? '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);
  return n || null;
}
