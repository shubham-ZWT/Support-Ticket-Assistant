/**
 * The chat panel. Loaded by widget.js only when a visitor first interacts with the launcher.
 * Renders inside the loader's Shadow DOM, so the host page's CSS cannot affect it and it cannot affect the page.
 */
import type { PanelContext, PanelHandle, WidgetConfig } from './types';

interface Citation {
  document: string;
  section: string;
  quote: string;
}
/** A page on the customer's website. The address comes from the server (a crawled page), never from the model. */
interface PageLink {
  title: string;
  url: string;
  kind?: string | null;
  description?: string | null;
}
interface Links {
  sources?: PageLink[];
  suggestions?: PageLink[];
}
interface ChatResponse {
  conversation_id: string | null;
  reply: string;
  citations: Citation[];
  sources?: PageLink[];
  suggestions?: PageLink[];
  escalated: boolean;
  needs_contact?: boolean;
}
interface ServerMessage {
  id: string;
  role: 'user' | 'assistant' | 'agent';
  content: string;
  citations: { documentTitle?: string; document?: string }[] | null;
  links?: Links;
}
type Role = 'user' | 'bot' | 'agent';

class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
  }
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const memory: Record<string, string> = {};
/** localStorage can throw (private mode, blocked cookies): fall back to memory so the chat still works. */
const store = {
  get(k: string): string | null {
    try {
      return localStorage.getItem(k);
    } catch {
      return memory[k] ?? null;
    }
  },
  set(k: string, v: string) {
    try {
      localStorage.setItem(k, v);
    } catch {
      memory[k] = v;
    }
  },
  del(k: string) {
    try {
      localStorage.removeItem(k);
    } catch {
      delete memory[k];
    }
  },
};

function randomId(): string {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Inline markdown on already-escaped text. Only http(s) links are produced, always with rel=noopener. */
function inline(s: string): string {
  return s
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/(^|[\s(])(https?:\/\/[^\s<)]+[^\s<).,;:!?])/g, '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>');
}

/** A deliberately small markdown subset (paragraphs, lists, bold, italic, code, links). HTML is always escaped first. */
function md(text: string): string {
  let out = '';
  let list: 'ul' | 'ol' | null = null;
  let para: string[] = [];
  const flushPara = () => {
    if (para.length) out += '<p>' + para.map(inline).join('<br>') + '</p>';
    para = [];
  };
  const closeList = () => {
    if (list) out += '</' + list + '>';
    list = null;
  };
  const lines = esc(text).split('\n');
  /** Items separated by blank lines are still one list: only a blank line followed by something else ends it. */
  const nextIsItem = (from: number, t: 'ul' | 'ol') => {
    let j = from;
    while (j < lines.length && !(lines[j] ?? '').trim()) j++;
    const l = lines[j] ?? '';
    return t === 'ul' ? /^\s*[-*•]\s+/.test(l) : /^\s*\d+[.)]\s+/.test(l);
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const ul =/^\s*[-*•]\s+(.*)$/.exec(line);
    const ol = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    const item = ul ?? ol;
    if (item) {
      flushPara();
      const t = ul ? 'ul' : 'ol';
      if (list !== t) {
        closeList();
        out += '<' + t + '>';
        list = t;
      }
      out += '<li>' + inline(item[1] ?? '') + '</li>';
    } else if (!line.trim()) {
      flushPara();
      if (list && !nextIsItem(i + 1, list)) closeList();
    } else {
      closeList();
      para.push(line);
    }
  }
  flushPara();
  closeList();
  return out;
}

const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------

function css(c: WidgetConfig, onPrimary: string): string {
  const edge = c.position === 'left' ? 'left' : 'right';
  const light = '--bg:#fff;--fg:#16161a;--muted:#6b6b73;--line:#e6e6e2;--soft:#f4f4f2;--err:#b42318;--errbg:#fdeeec;';
  const dark = '--bg:#17171a;--fg:#f2f2f0;--muted:#9a9aa3;--line:#2a2a30;--soft:#222226;--err:#f58a80;--errbg:#2c1412;';
  return `
.p{${light}--pri:${c.primaryColor};--onpri:${onPrimary};
position:fixed;bottom:calc(88px + var(--sa-y,0px));${edge}:calc(20px + var(--sa-x,0px));width:380px;max-width:calc(100vw - 32px);height:min(640px,calc(100vh - 112px - var(--sa-y,0px)));
display:flex;flex-direction:column;background:var(--bg);color:var(--fg);border:1px solid var(--line);border-radius:16px;overflow:hidden;
box-shadow:0 2px 8px rgba(0,0,0,.08),0 24px 48px -12px rgba(0,0,0,.28);
font:14px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;letter-spacing:normal;word-spacing:normal;
text-align:start;text-transform:none;font-style:normal;-webkit-text-size-adjust:100%;
visibility:hidden;opacity:0;transform:translateY(12px) scale(.98);transform-origin:bottom ${edge};
transition:opacity .2s ease,transform .2s ease,visibility 0s linear .2s}
.p.show{visibility:visible;opacity:1;transform:none;transition-delay:0s}
.p[data-theme=dark]{${dark}}
@media (prefers-color-scheme:dark){.p[data-theme=auto]{${dark}}}
.p *{box-sizing:border-box}
.h{display:flex;align-items:center;gap:10px;padding:14px 12px 14px 18px;background:var(--pri);color:var(--onpri)}
.lg{width:36px;height:36px;flex:none;object-fit:contain;border-radius:8px;background:#fff;padding:3px}
.t{flex:1;min-width:0;display:flex;flex-direction:column}
.t strong{font-size:15px;font-weight:600;line-height:1.3;letter-spacing:-.01em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.t span{font-size:12px;opacity:.8;line-height:1.3;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ib{width:32px;height:32px;border:0;border-radius:8px;background:transparent;color:inherit;display:flex;align-items:center;justify-content:center;cursor:pointer;opacity:.85}
.ib:hover{background:rgba(127,127,127,.22);opacity:1}
.ib:focus-visible,.s:focus-visible,.chip:focus-visible,.retry:focus-visible{outline:2px solid var(--pri);outline-offset:2px}
.h .ib:focus-visible{outline-color:var(--onpri)}
.ib svg{width:18px;height:18px}
.m{flex:1;overflow-y:auto;padding:16px 14px 8px;display:flex;flex-direction:column;gap:10px;scroll-behavior:smooth;overscroll-behavior:contain}
.r{display:flex;flex-direction:column;max-width:88%;animation:up .22s ease both}
.r.user{align-self:flex-end;align-items:flex-end}
.r.bot,.r.agent{align-self:flex-start;align-items:flex-start}
.who{font-size:11px;color:var(--muted);margin:0 4px 2px;font-weight:500}
.bb{padding:9px 13px;border-radius:16px;word-wrap:break-word;overflow-wrap:anywhere}
.user .bb{background:var(--pri);color:var(--onpri);border-bottom-right-radius:4px;white-space:pre-wrap}
.bot .bb,.agent .bb{background:var(--soft);border-bottom-left-radius:4px}
.agent .bb{border:1px solid var(--pri)}
.bb p{margin:0}.bb p+p,.bb p+ul,.bb p+ol,.bb ul+p,.bb ol+p{margin-top:8px}
.bb ul,.bb ol{margin:0;padding-left:20px}.bb li+li{margin-top:2px}
.bb a{color:inherit;text-decoration:underline;text-underline-offset:2px}
.bb code{font:12.5px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;background:rgba(127,127,127,.18);padding:1px 5px;border-radius:4px}
.src{margin:4px 4px 0;font-size:11.5px;color:var(--muted);display:flex;flex-wrap:wrap;gap:4px 6px;align-items:center}
.src b{font-weight:500}
.src span,.src a{border:1px solid var(--line);border-radius:6px;padding:0 6px;line-height:18px}
.src a{color:inherit;text-decoration:none}.src a:hover,.src a:focus-visible{background:var(--soft);text-decoration:underline}
.more{margin:8px 4px 0;font-size:12.5px}
.more .t{font-size:11.5px;color:var(--muted);margin-bottom:4px}
.more a{display:block;border:1px solid var(--line);border-radius:10px;padding:7px 10px;margin-top:4px;color:inherit;text-decoration:none}
.more a:hover,.more a:focus-visible{background:var(--soft)}
.more a b{display:block;font-weight:500}
.more a span{display:block;color:var(--muted);font-size:11.5px;margin-top:1px;line-height:1.35}
.note{align-self:center;max-width:92%;text-align:center;font-size:12px;color:var(--muted);background:var(--soft);border-radius:10px;padding:6px 12px}
.cf{align-self:stretch;border:1px solid var(--line);border-radius:12px;padding:10px;display:flex;flex-direction:column;gap:8px;background:var(--bg)}
.cf label{font-size:12.5px;color:var(--muted)}
.cf .row{display:flex;gap:8px}
.cf input{flex:1;min-width:0;border:1px solid var(--line);background:var(--bg);color:var(--fg);border-radius:10px;padding:8px 10px;font:inherit;outline:none}
.cf input:focus{border-color:var(--pri);box-shadow:0 0 0 3px color-mix(in srgb,var(--pri) 18%,transparent)}
.cf button{border:0;border-radius:10px;background:var(--pri);color:var(--onpri);padding:0 14px;font:inherit;font-weight:500;cursor:pointer}
.cf button:disabled{opacity:.5;cursor:not-allowed}
.cf .cerr{color:var(--err);font-size:12.5px}
.cf .fine{font-size:11px;color:var(--muted)}
.err{align-self:flex-start;max-width:92%;background:var(--errbg);color:var(--err);border-radius:12px;padding:9px 13px;font-size:13px}
.retry{margin-top:6px;display:block;border:1px solid currentColor;background:transparent;color:inherit;border-radius:8px;padding:3px 10px;font:inherit;font-size:12.5px;cursor:pointer}
.chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:2px}
.chip{border:1px solid var(--line);background:var(--bg);color:var(--fg);border-radius:10px;padding:6px 11px;font:inherit;font-size:13px;cursor:pointer;text-align:left;transition:background .15s,border-color .15s}
.chip:hover{background:var(--soft);border-color:var(--muted)}
.dots{display:flex;gap:4px;padding:13px 14px}
.dots i{width:6px;height:6px;border-radius:50%;background:var(--muted);animation:b 1.1s infinite ease-in-out}
.dots i:nth-child(2){animation-delay:.15s}.dots i:nth-child(3){animation-delay:.3s}
.vh{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.f{display:flex;align-items:flex-end;gap:8px;padding:10px 12px;border-top:1px solid var(--line)}
.f textarea{flex:1;resize:none;border:1px solid var(--line);background:var(--bg);color:var(--fg);border-radius:12px;padding:9px 12px;font:inherit;line-height:1.4;max-height:120px;min-height:38px;overflow-y:hidden;outline:none}
.f textarea::placeholder{color:var(--muted)}
.f textarea:focus{border-color:var(--pri);box-shadow:0 0 0 3px color-mix(in srgb,var(--pri) 18%,transparent)}
.s{width:38px;height:38px;flex:none;border:0;border-radius:12px;background:var(--pri);color:var(--onpri);display:flex;align-items:center;justify-content:center;cursor:pointer;transition:opacity .15s}
.s:disabled{opacity:.4;cursor:not-allowed}
.s svg{width:18px;height:18px}
.b{padding:0 12px 9px;text-align:center;font-size:11px;color:var(--muted)}
@keyframes up{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
@keyframes b{0%,60%,100%{transform:translateY(0);opacity:.5}30%{transform:translateY(-4px);opacity:1}}
@media (max-width:480px){.p{inset:0;width:100%;max-width:none;height:100vh;height:100dvh;border-radius:0;border:0}}
.p.c{inset:0;width:100%;max-width:none;height:100%;border-radius:0;border:0;box-shadow:none;transform:none;padding-bottom:env(safe-area-inset-bottom,0px)}
.p.c .h{padding-top:max(14px,env(safe-area-inset-top,0px));padding-left:max(18px,env(safe-area-inset-left,0px));padding-right:max(12px,env(safe-area-inset-right,0px))}
.p.c .m{padding-left:max(14px,env(safe-area-inset-left,0px));padding-right:max(14px,env(safe-area-inset-right,0px))}
.p.c .ib{width:42px;height:42px}
.p.c .s{width:44px;height:44px}
.p.c .f textarea,.p.c .cf input{font-size:16px}
.p.c .chip{padding:9px 13px;font-size:14px}
.p.c .bb{font-size:15px}
@media (prefers-reduced-motion:reduce){.p,.r,.dots i,.chip{animation:none;transition:none}.m{scroll-behavior:auto}}
`;
}

// ---------------------------------------------------------------------------
// The panel
// ---------------------------------------------------------------------------

const ICONS = {
  close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  restart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>',
  send: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg>',
};

const CONVERSATION_TTL_MS = 24 * 60 * 60 * 1000;
const POLL_MS = 10_000;

function mount(ctx: PanelContext): PanelHandle {
  const { root, config, apiBase, apiKey } = ctx;
  const convKey = 'sa:conv:' + apiKey.slice(-8);
  let visitorId = store.get('sa:visitor');
  if (!visitorId) store.set('sa:visitor', (visitorId = randomId()));

  let conversationId: string | null = null;
  let busy = false;
  let isOpen = false;
  let pollTimer: ReturnType<typeof setInterval> | undefined;
  let revealTimer: ReturnType<typeof setInterval> | undefined;
  const seenAgent = new Set<string>();

  // ---- DOM ----
  const style = el('style');
  style.textContent = css(config, ctx.onPrimary);
  const panel = el('section', 'p');
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', config.title);
  panel.dataset.theme = config.theme;
  panel.innerHTML =
    '<header class="h"><div class="t"><strong></strong><span></span></div>' +
    '<button class="ib new" type="button" aria-label="Start a new conversation" title="New conversation">' + ICONS.restart + '</button>' +
    '<button class="ib close" type="button" aria-label="Close chat">' + ICONS.close + '</button></header>' +
    '<div class="m" role="log" aria-live="polite" aria-relevant="additions"></div>' +
    '<form class="f"><textarea rows="1" maxlength="2000" aria-label="Your message"></textarea>' +
    '<button class="s" type="submit" aria-label="Send message" disabled>' + ICONS.send + '</button></form>' +
    (config.showBranding ? '<div class="b">Powered by Support Assistant</div>' : '');
  (panel.querySelector('.t strong') as HTMLElement).textContent = config.title;
  if (config.logoUrl && /^https?:\/\//i.test(config.logoUrl)) {
    const logo = el('img', 'lg');
    logo.alt = '';
    logo.decoding = 'async';
    logo.referrerPolicy = 'no-referrer';
    logo.onerror = () => logo.remove(); // A broken image must not leave a hole in the header.
    logo.src = config.logoUrl;
    panel.querySelector('.h')!.prepend(logo);
  }
  const subtitle = panel.querySelector('.t span') as HTMLElement;
  subtitle.textContent = config.subtitle;
  if (!config.subtitle) subtitle.style.display = 'none';
  const log = panel.querySelector('.m') as HTMLElement;
  const form = panel.querySelector('form') as HTMLFormElement;
  const input = panel.querySelector('textarea') as HTMLTextAreaElement;
  const sendBtn = panel.querySelector('.s') as HTMLButtonElement;
  input.placeholder = config.placeholder;
  root.append(style, panel);

  // ---- rendering ----
  const scroll = () => {
    log.scrollTop = log.scrollHeight;
  };

  /** Only plain web links are ever made clickable. */
  function safeHref(url: string): string | null {
    try {
      const u = new URL(url);
      return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : null;
    } catch {
      return null;
    }
  }

  function pageLink(l: PageLink, cls?: string): HTMLAnchorElement | null {
    const href = safeHref(l.url);
    if (!href) return null;
    const a = el('a', cls);
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    return a;
  }

  /** "Sources": the pages the answer is built from, as links. Documents without a web address show as plain labels. */
  function sourcesFor(citations: Citation[] | undefined, links?: Links): HTMLElement | null {
    const pages = (links?.sources ?? []).filter((l) => safeHref(l.url));
    const names = Array.from(new Set((citations ?? []).map((c) => c.document).filter(Boolean)));
    if (!pages.length && !names.length) return null;
    const box = el('div', 'src');
    box.appendChild(el('b', undefined, 'Sources:'));
    if (pages.length) {
      for (const p of pages.slice(0, 4)) {
        const a = pageLink(p);
        if (!a) continue;
        a.textContent = p.title;
        box.appendChild(a);
      }
    } else {
      for (const n of names.slice(0, 4)) box.appendChild(el('span', undefined, n));
    }
    return box;
  }

  /** "Further reading": other pages on the site about the same question. */
  function suggestionsFor(links?: Links): HTMLElement | null {
    const items = (links?.suggestions ?? []).filter((l) => safeHref(l.url)).slice(0, 3);
    if (!items.length) return null;
    const box = el('div', 'more');
    box.appendChild(el('div', 't', 'You might also find these helpful'));
    for (const s of items) {
      const a = pageLink(s);
      if (!a) continue;
      a.appendChild(el('b', undefined, s.title));
      if (s.description) a.appendChild(el('span', undefined, s.description));
      box.appendChild(a);
    }
    return box;
  }

  function addRow(role: Role, text: string, citations?: Citation[], links?: Links): HTMLElement {
    const row = el('div', 'r ' + role);
    if (role === 'agent') row.appendChild(el('span', 'who', 'Team member'));
    const bubble = el('div', 'bb');
    if (role === 'user') bubble.textContent = text;
    else bubble.innerHTML = md(text);
    row.appendChild(bubble);
    const src = sourcesFor(citations, links);
    if (src) row.appendChild(src);
    const more = suggestionsFor(links);
    if (more) row.appendChild(more);
    log.appendChild(row);
    scroll();
    return row;
  }

  function addNote(text: string) {
    log.appendChild(el('div', 'note', text));
    scroll();
  }

  // ---- hand-off: ask how the team can reach the visitor ----
  let contactForm: HTMLElement | null = null;
  function removeContactForm() {
    contactForm?.remove();
    contactForm = null;
  }
  function showContactForm() {
    if (contactForm || !conversationId) return;
    const form = el('form', 'cf');
    const label = el('label', undefined, 'Your email, so our team can reply to you');
    label.htmlFor = 'sa-contact-email';
    const row = el('div', 'row');
    const field = el('input');
    field.id = 'sa-contact-email';
    field.type = 'email';
    field.required = true;
    field.autocomplete = 'email';
    field.placeholder = 'you@example.com';
    field.maxLength = 254;
    const btn = el('button', undefined, 'Send');
    btn.type = 'submit';
    row.append(field, btn);
    const error = el('div', 'cerr');
    error.setAttribute('role', 'alert');
    error.hidden = true;
    form.append(label, row, error, el('div', 'fine', "We'll use this only to reply to your request."));
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const email = field.value.trim();
      if (!email || !conversationId) return;
      btn.disabled = true;
      error.hidden = true;
      call<null>(`/v1/conversations/${conversationId}/contact`, { method: 'POST', body: JSON.stringify({ email, user_id: visitorId }) })
        .then(() => {
          removeContactForm();
          addNote('Thanks! Our team will email you at ' + email + '.');
        })
        .catch((e) => {
          error.textContent = e instanceof Error ? e.message : 'Something went wrong. Please try again.';
          error.hidden = false;
          btn.disabled = false;
        });
    });
    contactForm = form;
    log.appendChild(form);
    scroll();
  }

  function showTyping(): HTMLElement {
    const row = el('div', 'r bot');
    const dots = el('div', 'bb dots');
    dots.innerHTML = '<i></i><i></i><i></i><span class="vh">The assistant is typing</span>';
    row.appendChild(dots);
    log.appendChild(row);
    scroll();
    return row;
  }

  /** The reply only leaves the server after its safety checks, so it is revealed progressively here for readability. */
  function reveal(text: string, citations: Citation[], links?: Links): Promise<void> {
    const words = text.split(/(\s+)/);
    if (reducedMotion() || words.length < 8) {
      addRow('bot', text, citations, links);
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const row = addRow('bot', '');
      const bubble = row.querySelector('.bb') as HTMLElement;
      let n = 0;
      const finish = () => {
        clearInterval(revealTimer);
        revealTimer = undefined;
        bubble.innerHTML = md(text);
        const src = sourcesFor(citations, links);
        if (src) row.appendChild(src);
        const more = suggestionsFor(links);
        if (more) row.appendChild(more);
        scroll();
        resolve();
      };
      bubble.addEventListener('click', () => revealTimer && finish(), { once: true });
      revealTimer = setInterval(() => {
        n += 3;
        if (n >= words.length) return finish();
        bubble.innerHTML = md(words.slice(0, n).join(''));
        scroll();
      }, 22);
    });
  }

  function showGreeting() {
    addRow('bot', config.greeting);
    if (config.suggestedQuestions.length) {
      const chips = el('div', 'chips');
      chips.dataset.chips = '1';
      for (const q of config.suggestedQuestions) {
        const b = el('button', 'chip', q);
        b.type = 'button';
        b.addEventListener('click', () => void send(q));
        chips.appendChild(b);
      }
      log.appendChild(chips);
    }
  }

  // ---- network ----
  async function call<T>(path: string, init?: RequestInit): Promise<T> {
    let res: Response;
    try {
      res = await fetch(apiBase + path, {
        ...init,
        credentials: 'omit',
        headers: { 'x-api-key': apiKey, ...(init?.body ? { 'content-type': 'application/json' } : {}) },
      });
    } catch {
      throw new ApiError("Couldn't reach support right now. Check your connection and try again.", 0, 'network');
    }
    const data = (await res.json().catch(() => null)) as { error?: { message?: string; code?: string } } | null;
    if (!res.ok) throw new ApiError(data?.error?.message ?? 'Something went wrong. Please try again.', res.status, data?.error?.code);
    return data as T;
  }

  const persist = () => (conversationId ? store.set(convKey, JSON.stringify({ id: conversationId, at: Date.now() })) : store.del(convKey));

  async function send(raw: string, isRetry = false) {
    const text = raw.trim();
    if (!text || busy) return;
    busy = true;
    sendBtn.disabled = true;
    log.querySelector('[data-chips]')?.remove();
    if (!isRetry) addRow('user', text);
    input.value = '';
    resize();
    const typing = showTyping();
    try {
      let data: ChatResponse;
      const body = (cid: string | null) => JSON.stringify({ message: text, conversation_id: cid ?? undefined, user_id: visitorId });
      try {
        data = await call<ChatResponse>('/v1/chat', { method: 'POST', body: body(conversationId) });
      } catch (e) {
        // The stored conversation is gone or was closed: quietly start a fresh one.
        if (conversationId && e instanceof ApiError && (e.status === 404 || e.status === 409)) {
          conversationId = null;
          data = await call<ChatResponse>('/v1/chat', { method: 'POST', body: body(null) });
        } else throw e;
      }
      conversationId = data.conversation_id ?? conversationId;
      persist();
      typing.remove();
      await reveal(data.reply, data.citations, { sources: data.sources, suggestions: data.suggestions });
      if (data.escalated) {
        if (!pollTimer) {
          addNote(data.needs_contact ? "I'm passing this to our team. Leave your email below so they can reply to you." : 'Our team has your request and will reply by email.');
        }
        if (data.needs_contact) showContactForm();
        else removeContactForm();
        startPolling();
      }
    } catch (e) {
      typing.remove();
      const err = el('div', 'err');
      err.setAttribute('role', 'alert');
      err.appendChild(document.createTextNode(e instanceof Error ? e.message : 'Something went wrong.'));
      const canRetry = !(e instanceof ApiError) || e.status === 0 || e.status >= 500;
      if (canRetry) {
        const retry = el('button', 'retry', 'Try again');
        retry.type = 'button';
        retry.addEventListener('click', () => {
          err.remove();
          void send(text, true);
        });
        err.appendChild(retry);
      }
      log.appendChild(err);
      scroll();
    } finally {
      busy = false;
      sendBtn.disabled = !input.value.trim();
      if (isOpen) input.focus({ preventScroll: true });
    }
  }

  // ---- human handoff: pick up an agent's replies while the conversation is escalated ----
  function startPolling() {
    if (pollTimer || !conversationId) return;
    pollTimer = setInterval(() => void poll(), POLL_MS);
  }
  function stopPolling() {
    clearInterval(pollTimer);
    pollTimer = undefined;
  }
  async function poll() {
    if (!conversationId || !isOpen || document.hidden) return;
    try {
      const c = await call<{ status: string; messages: ServerMessage[] }>(
        `/v1/conversations/${conversationId}?user_id=${encodeURIComponent(visitorId!)}`,
      );
      for (const m of c.messages) {
        if (m.role === 'agent' && !seenAgent.has(m.id)) {
          seenAgent.add(m.id);
          addRow('agent', m.content);
        }
      }
      if (c.status !== 'escalated') stopPolling();
    } catch {
      /* transient: try again on the next tick */
    }
  }

  // ---- session restore / reset ----
  async function restore() {
    let saved: { id: string; at: number } | null = null;
    try {
      saved = JSON.parse(store.get(convKey) ?? 'null');
    } catch {
      saved = null;
    }
    if (!saved || Date.now() - saved.at > CONVERSATION_TTL_MS) {
      store.del(convKey);
      return;
    }
    try {
      const c = await call<{ id: string; status: string; needsContact?: boolean; messages: ServerMessage[] }>(
        `/v1/conversations/${saved.id}?user_id=${encodeURIComponent(visitorId!)}`,
      );
      if (c.status === 'closed' || !c.messages.length || conversationId) return;
      conversationId = c.id;
      log.textContent = '';
      for (const m of c.messages.slice(-40)) {
        if (m.role === 'user') addRow('user', m.content);
        else if (m.role === 'agent') {
          seenAgent.add(m.id);
          addRow('agent', m.content);
        } else addRow('bot', m.content, undefined, m.links);
      }
      if (c.status === 'escalated') {
        startPolling();
        if (c.needsContact) showContactForm();
      }
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) store.del(convKey);
    }
  }

  function reset() {
    clearInterval(revealTimer);
    revealTimer = undefined;
    stopPolling();
    contactForm = null;
    conversationId = null;
    seenAgent.clear();
    store.del(convKey);
    log.textContent = '';
    busy = false;
    showGreeting();
    input.focus({ preventScroll: true });
  }

  // ---- input ----
  function resize() {
    input.style.height = 'auto';
    // scrollHeight leaves out the border, so add it back; otherwise the box is a hair too short and shows a scrollbar.
    const border = input.offsetHeight - input.clientHeight;
    const wanted = input.scrollHeight + border;
    input.style.height = Math.min(wanted, 120) + 'px';
    // The scrollbar appears only once the text is taller than the box can grow.
    input.style.overflowY = wanted > 120 ? 'auto' : 'hidden';
  }
  input.addEventListener('input', () => {
    resize();
    sendBtn.disabled = busy || !input.value.trim();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      void send(input.value);
    }
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    void send(input.value);
  });
  panel.querySelector('.close')!.addEventListener('click', () => ctx.onClose());
  panel.querySelector('.new')!.addEventListener('click', reset);
  panel.addEventListener('keydown', (e) => {
    if ((e as KeyboardEvent).key === 'Escape') ctx.onClose();
  });

  showGreeting();
  void restore();

  // ---- phones and small windows: fill exactly what the visitor can see ----
  // Sizing against the layout viewport is wrong on real phones. When the host page is a little wider than the screen,
  // or the on-screen keyboard is up, the layout viewport is bigger than the visible area and the panel would run off
  // the edge (close and send buttons out of reach). The visual viewport is the part actually on screen.
  const vv = window.visualViewport;
  const coarse = matchMedia('(pointer:coarse)').matches;
  const isCompact = () => (vv ? vv.width : innerWidth) <= 480 || (vv ? vv.height : innerHeight) <= 520 || (coarse && screen.width <= 600);
  let locked: string | null = null;
  let raf = 0;

  function fit() {
    raf = 0;
    const compact = isCompact();
    panel.classList.toggle('c', compact);
    const props: [string, string][] = vv
      ? [['left', vv.offsetLeft + 'px'], ['top', vv.offsetTop + 'px'], ['width', vv.width + 'px'], ['height', vv.height + 'px']]
      : [];
    for (const [k, v] of props) compact ? panel.style.setProperty(k, v) : panel.style.removeProperty(k);
    // A full-screen chat should not let the page scroll away behind it.
    const html = document.documentElement;
    if (compact && isOpen && locked === null) {
      locked = html.style.overflow;
      html.style.overflow = 'hidden';
    } else if ((!compact || !isOpen) && locked !== null) {
      html.style.overflow = locked;
      locked = null;
    }
  }
  const refit = () => {
    if (!raf) raf = requestAnimationFrame(fit);
  };
  const track = (on: boolean) => {
    const m = on ? 'addEventListener' : 'removeEventListener';
    window[m]('resize', refit);
    window[m]('orientationchange', refit);
    vv?.[m]('resize', refit);
    vv?.[m]('scroll', refit);
  };

  return {
    open() {
      isOpen = true;
      fit();
      track(true);
      panel.classList.add('show');
      scroll();
      setTimeout(() => input.focus({ preventScroll: true }), 60);
      void poll();
    },
    close() {
      isOpen = false;
      panel.classList.remove('show');
      track(false);
      fit(); // releases the scroll lock
    },
    destroy() {
      isOpen = false;
      track(false);
      fit();
      clearInterval(revealTimer);
      stopPolling();
      style.remove();
      panel.remove();
    },
  };
}

if (window.SupportAssistant) window.SupportAssistant._mountPanel = mount;
