import { env } from '../config/env';
import { safeFetch } from './safeFetch';

/**
 * robots.txt, per RFC 9309: the group that names our product token wins, otherwise "*"; the longest matching rule
 * wins and Allow beats Disallow on a tie; `*` and `$` work in paths. A missing file (4xx) allows everything. A
 * server error or an unreachable site is NOT permission: the page is retried later instead of being crawled blind.
 */

interface Rule {
  allow: boolean;
  path: string;
}

export interface RobotsPolicy {
  rules: Rule[];
  crawlDelaySec: number | null;
  /** True when robots.txt could not be fetched (5xx / network); nothing may be fetched from the host for now. */
  unavailable: boolean;
}

const TTL_MS = 60 * 60_000;
const cache = new Map<string, { at: number; policy: RobotsPolicy }>();
const productToken = () => env.CRAWL_USER_AGENT.split(/[\/\s]/)[0]!.toLowerCase();

export function parseRobots(text: string, token = productToken()): RobotsPolicy {
  type Group = { agents: string[]; rules: Rule[]; delay: number | null };
  const groups: Group[] = [];
  let current: Group | null = null;
  let lastWasAgent = false;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*/, '').trim();
    if (!line) continue;
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const field = m[1]!.toLowerCase();
    const value = m[2]!.trim();
    if (field === 'user-agent') {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [], delay: null };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!current) continue;
    if (field === 'allow' || field === 'disallow') {
      if (value) current.rules.push({ allow: field === 'allow', path: value });
      // An empty Disallow means "allow everything": no rule needed.
    } else if (field === 'crawl-delay') {
      const n = Number(value);
      if (Number.isFinite(n) && n >= 0) current.delay = n;
    }
  }

  const specific = groups.filter((g) => g.agents.some((a) => a !== '*' && token.includes(a)));
  const chosen = specific.length ? specific : groups.filter((g) => g.agents.includes('*'));
  return {
    rules: chosen.flatMap((g) => g.rules),
    crawlDelaySec: chosen.map((g) => g.delay).find((d) => d !== null) ?? null,
    unavailable: false,
  };
}

function matches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith('$');
  const body = anchored ? pattern.slice(0, -1) : pattern;
  const re = new RegExp('^' + body.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + (anchored ? '$' : ''));
  return re.test(path);
}

export function isAllowed(policy: RobotsPolicy, pathAndQuery: string): boolean {
  if (policy.unavailable) return false;
  let best: Rule | null = null;
  for (const r of policy.rules) {
    if (!matches(r.path, pathAndQuery)) continue;
    if (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow && !best.allow)) best = r;
  }
  return best ? best.allow : true;
}

export async function getRobotsPolicy(origin: string): Promise<RobotsPolicy> {
  const hit = cache.get(origin);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.policy;

  let policy: RobotsPolicy;
  try {
    const res = await safeFetch(`${origin}/robots.txt`, { maxBytes: 512 * 1024, timeoutMs: 10_000, accept: 'text/plain,*/*;q=0.5' });
    if (res.status >= 500) policy = { rules: [], crawlDelaySec: null, unavailable: true };
    else if (res.status >= 400) policy = { rules: [], crawlDelaySec: null, unavailable: false };
    else policy = parseRobots(res.body.toString('utf8'));
  } catch {
    policy = { rules: [], crawlDelaySec: null, unavailable: true };
  }
  // An unavailable answer is cached only briefly so the host is tried again soon.
  cache.set(origin, { at: policy.unavailable ? Date.now() - TTL_MS + 60_000 : Date.now(), policy });
  return policy;
}

export async function checkRobots(url: URL): Promise<{ allowed: boolean; unavailable: boolean; crawlDelaySec: number | null }> {
  const policy = await getRobotsPolicy(url.origin);
  return { allowed: isAllowed(policy, url.pathname + url.search), unavailable: policy.unavailable, crawlDelaySec: policy.crawlDelaySec };
}
