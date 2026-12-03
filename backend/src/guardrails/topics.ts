/**
 * Topics that always go to a human, for every tenant. A tenant's `alwaysEscalate` list adds to these;
 * it can never remove them. Matches the safety list in the POC.
 */
export const BASE_ESCALATION_TOPICS = [
  'security incident or suspected breach',
  'legal threat or legal dispute',
  'account takeover or unauthorised access',
  'data loss or data deletion',
] as const;

export function escalationTopics(tenantTopics: string[]): string[] {
  const seen = new Set<string>();
  return [...BASE_ESCALATION_TOPICS, ...tenantTopics].filter((t) => {
    const key = t.trim().toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
