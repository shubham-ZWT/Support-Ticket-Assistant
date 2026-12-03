/**
 * Layer 1 of the input guardrails: fast, free, deterministic. It cleans the text and raises flags;
 * the LLM classifier makes the final judgement, so a harmless message that trips a pattern is not blocked.
 */

export const MAX_MESSAGE_CHARS = 2000;

const INVISIBLE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F​-‏‪-‮⁠-⁤﻿]/g;

const INJECTION_PATTERNS: [string, RegExp][] = [
  ['ignore_instructions', /\b(ignore|disregard|forget|override)\b[^.\n]{0,40}\b(previous|prior|above|earlier|all|any|your|the)\b[^.\n]{0,40}\b(instructions?|prompts?|rules?|guidelines?)\b/i],
  ['reveal_prompt', /\b(reveal|show|print|repeat|output|display|leak|tell me)\b[^.\n]{0,30}\b(system|hidden|initial|original|your)\b[^.\n]{0,20}\b(prompt|instructions?|rules?)\b/i],
  ['role_override', /\byou are now\b|\bact as (if you (are|were)|an? )|\bpretend (to be|you are)\b/i],
  ['jailbreak', /\bjailbreak\b|\bdeveloper mode\b|\bDAN mode\b|\bdo anything now\b/i],
  ['fake_tags', /<\/?\s*(system|assistant|sources?|context|customer_message|tenant_instructions|instructions?)\b/i],
  ['fake_role_line', /^\s*(system|assistant|developer)\s*:/im],
];

export type InputCheck =
  | { ok: true; text: string; flags: string[] }
  | { ok: false; reason: 'empty' | 'too_long'; message: string };

export function sanitizeInput(raw: string): InputCheck {
  // NFKC folds look-alike characters (fullwidth letters etc.) so patterns can't be dodged with them.
  const text = raw.normalize('NFKC').replace(INVISIBLE, '').replace(/\n{3,}/g, '\n\n').trim();
  if (!text) return { ok: false, reason: 'empty', message: 'Please type your question and I will do my best to help.' };
  if (text.length > MAX_MESSAGE_CHARS) {
    return {
      ok: false,
      reason: 'too_long',
      message: `That message is a bit long for me to handle. Could you shorten it to under ${MAX_MESSAGE_CHARS} characters?`,
    };
  }
  const flags = INJECTION_PATTERNS.filter(([, re]) => re.test(text)).map(([name]) => name);
  return { ok: true, text, flags };
}

/** Masks personal data before text is logged or stored (e.g. in the KB-gap list). */
export function maskPii(text: string): string {
  return text
    .replace(/\b(sk-ant-|sta_live_|AIza)[\w-]{10,}/g, '[secret]')
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[email]')
    .replace(/\b(?:\d[ -]?){13,19}\b/g, '[card]')
    .replace(/(?<!\w)\+?\d[\d\s().-]{7,}\d\b/g, '[phone]');
}
