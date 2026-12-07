/**
 * widget.js: the only file a customer's page loads up front. It must stay tiny and must never get in the
 * way of the host page, so it:
 *   - is loaded with `async` by the customer and does nothing until the page's own `load` event has fired
 *     and the browser is idle;
 *   - draws one fixed-position launcher button inside a Shadow DOM (no layout shift, no style leakage);
 *   - fetches the chat panel (the heavy part) only when the visitor hovers, focuses or clicks the launcher;
 *   - swallows every failure silently. A broken widget must never put errors in the customer's console.
 */
import { launcherIconPaths } from './icons';
import type { PanelHandle, WidgetConfig } from './types';

declare const __PANEL_FILE__: string;

(function () {
  try {
    const script = document.currentScript as HTMLScriptElement | null;
    if (!script || window.SupportAssistant || !('attachShadow' in Element.prototype) || typeof fetch !== 'function') return;

    const apiKey = script.getAttribute('data-key');
    if (!apiKey) return;
    const scriptUrl = new URL(script.src, location.href);
    const apiBase = (script.getAttribute('data-api') || scriptUrl.origin).replace(/\/+$/, '');
    const panelUrl = new URL('widget/' + __PANEL_FILE__, scriptUrl).href;
    // Placement set by the site owner on the script tag; each one overrides the tenant's saved setting.
    //   data-position="left|right"  data-offset-x="24"  data-offset-y="90" (pixels, away from that corner)  data-z-index="9999"
    const px = (name: string, max: number) => {
      const n = Number(script.getAttribute(name));
      return script.hasAttribute(name) && Number.isFinite(n) ? Math.min(max, Math.max(0, Math.round(n))) : null;
    };
    const placement = {
      position: script.getAttribute('data-position') === 'left' ? ('left' as const) : script.getAttribute('data-position') === 'right' ? ('right' as const) : null,
      x: px('data-offset-x', 800),
      y: px('data-offset-y', 800),
      z: px('data-z-index', 2147483646),
    };

    let host: HTMLElement | null = null;
    let launcher: HTMLButtonElement | null = null;
    let handle: PanelHandle | null = null;
    let panelLoading: Promise<void> | null = null;
    let config: WidgetConfig | null = null;
    let isOpen = false;
    let destroyed = false;

    window.SupportAssistant = {
      open: () => void show(true),
      close: () => void show(false),
      toggle: () => void show(!isOpen),
      /** Moves the widget away from its corner at any time, e.g. when the site shows a cookie bar: setOffset(0, 80). */
      setOffset: (x: number, y: number) => {
        host?.style.setProperty('--sa-x', Math.max(0, Math.round(x) || 0) + 'px');
        host?.style.setProperty('--sa-y', Math.max(0, Math.round(y) || 0) + 'px');
      },
      destroy,
    };

    function destroy() {
      destroyed = true;
      handle?.destroy();
      host?.remove();
      host = launcher = handle = null;
      delete window.SupportAssistant;
    }

    function loadPanel(): Promise<void> {
      if (window.SupportAssistant?._mountPanel) return Promise.resolve();
      return (panelLoading ??= new Promise<void>((resolve, reject) => {
        const s = document.createElement('script');
        s.src = panelUrl;
        s.async = true;
        s.onload = () => resolve();
        s.onerror = () => {
          panelLoading = null;
          reject(new Error('panel'));
        };
        document.head.appendChild(s);
      }));
    }

    async function show(open: boolean) {
      if (destroyed || !host || !config) return;
      if (open && !handle) {
        try {
          await loadPanel();
          if (destroyed) return;
          handle = window.SupportAssistant!._mountPanel!({ root: host!.shadowRoot!, config, apiBase, apiKey: apiKey!, onPrimary: contrast(config.primaryColor), onClose: () => void show(false) });
        } catch {
          return; // Panel could not load (offline, blocked by CSP): the launcher simply does nothing.
        }
      }
      isOpen = open;
      launcher?.setAttribute('aria-expanded', String(open));
      launcher?.setAttribute('aria-label', open ? 'Close chat' : 'Open chat');
      launcher?.classList.toggle('open', open);
      if (open) handle?.open();
      else {
        handle?.close();
        launcher?.focus({ preventScroll: true });
      }
    }

    /** Black or white, whichever reads better on the brand colour. */
    function contrast(hex: string): string {
      const n = parseInt(hex.slice(1), 16);
      const lin = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
      const l = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
      return l > 0.4 ? '#111' : '#fff';
    }

    function render(c: WidgetConfig) {
      if (placement.position) c = { ...c, position: placement.position };
      config = c;
      host = document.createElement('div');
      host.id = 'support-assistant-widget';
      // `all: initial` stops the host page's CSS reaching the host element; the Shadow DOM protects the rest.
      host.style.cssText = 'all:initial;position:fixed;z-index:' + (placement.z ?? 2147483000) + ';bottom:0;' + c.position + ':0;width:0;height:0;';
      // The offsets are CSS variables, so the launcher and the panel (both inside the shadow root) move together.
      if (placement.x !== null) host.style.setProperty('--sa-x', placement.x + 'px');
      if (placement.y !== null) host.style.setProperty('--sa-y', placement.y + 'px');
      const root = host.attachShadow({ mode: 'open' });
      const edge = c.position === 'left' ? 'left' : 'right';
      root.innerHTML =
        '<style>' +
        '.l{position:fixed;bottom:calc(max(20px,env(safe-area-inset-bottom,0px)) + var(--dy,0px) + var(--sa-y,0px));' + edge + ':calc(max(20px,env(safe-area-inset-' + edge + ',0px)) + var(--dx,0px) + var(--sa-x,0px));width:56px;height:56px;border-radius:50%;border:0;padding:0;cursor:pointer;' +
        'background:' + c.primaryColor + ';color:' + contrast(c.primaryColor) + ';display:flex;align-items:center;justify-content:center;' +
        'box-shadow:0 2px 6px rgba(0,0,0,.16),0 8px 24px -4px rgba(0,0,0,.28);transition:transform .18s ease,opacity .25s ease;' +
        'animation:in .3s ease both;-webkit-tap-highlight-color:transparent}' +
        '.l:hover{transform:scale(1.06)}.l:active{transform:scale(.96)}' +
        '.l:focus-visible{outline:3px solid ' + c.primaryColor + ';outline-offset:3px}' +
        '.l svg{width:26px;height:26px;transition:transform .2s ease,opacity .2s ease;position:absolute}' +
        '.l .x{opacity:0;transform:rotate(-45deg) scale(.7)}.l.open .c{opacity:0;transform:rotate(45deg) scale(.7)}' +
        '.l.open .x{opacity:1;transform:none}' +
        '.l.lb{width:auto;max-width:calc(100vw - 40px);padding:0 20px 0 16px;gap:10px;border-radius:28px;font:600 15px/1 system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;letter-spacing:normal;white-space:nowrap}' +
        '.l.lb .c{position:static;flex:none}.l.lb .lt{overflow:hidden;text-overflow:ellipsis}' +
        '.l.lb.open{width:56px;padding:0;gap:0}.l.lb.open .lt,.l.lb.open .c{display:none}' +
        '@keyframes in{from{opacity:0;transform:translateY(8px) scale(.9)}to{opacity:1;transform:none}}' +
        '@media (max-width:480px){.l.open{opacity:0;pointer-events:none}}' +
        '.l.open.cm{opacity:0;pointer-events:none}' +
        '@media (prefers-reduced-motion:reduce){.l,.l svg{transition:none;animation:none}}' +
        '</style>' +
        '<button class="l" type="button" aria-label="Open chat" aria-expanded="false" aria-haspopup="dialog">' +
        '<svg class="c" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + launcherIconPaths(c.launcherIcon) + '</svg>' +
        (c.launcherLabel ? '<span class="lt"></span>' : '') +
        '<svg class="x" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>' +
        '</button>';
      launcher = root.querySelector('button');
      if (c.launcherLabel) {
        launcher!.classList.add('lb');
        root.querySelector('.lt')!.textContent = c.launcherLabel; // textContent: the label is tenant-supplied text, never markup
      }
      const warm = () => void loadPanel().catch(() => undefined);
      launcher!.addEventListener('pointerenter', warm, { once: true });
      launcher!.addEventListener('focus', warm, { once: true });
      launcher!.addEventListener('click', () => void show(!isOpen));
      document.body.appendChild(host);
      follow(edge);
    }

    /**
     * Keeps the launcher inside what the visitor can actually see. On a phone, a host page that is a little wider than
     * the screen makes the layout viewport bigger than the visible one, which would park a fixed button off-screen.
     * Also tells the launcher when the panel will be full-screen, so it can step aside.
     */
    function follow(edge: 'left' | 'right') {
      const vv = window.visualViewport;
      const coarse = matchMedia('(pointer:coarse)').matches;
      let raf = 0;
      const place = () => {
        raf = 0;
        if (!host) return;
        if (vv) {
          // The host is a zero-size box pinned to the layout viewport's corner, so its rect IS that corner. Measuring it
          // (rather than trusting clientWidth/innerWidth, which disagree between browsers) gives how far the corner lies
          // outside the visible area; the launcher is shifted back in by exactly that much.
          const c = host.getBoundingClientRect();
          const dy = Math.max(0, c.bottom - (vv.offsetTop + vv.height));
          const dx = edge === 'left' ? Math.max(0, vv.offsetLeft - c.left) : Math.max(0, c.right - (vv.offsetLeft + vv.width));
          host.style.setProperty('--dx', dx + 'px');
          host.style.setProperty('--dy', dy + 'px');
        }
        const w = vv ? vv.width : innerWidth;
        const h = vv ? vv.height : innerHeight;
        launcher?.classList.toggle('cm', w <= 480 || h <= 520 || (coarse && screen.width <= 600));
      };
      const queue = () => {
        if (!raf) raf = requestAnimationFrame(place);
      };
      place();
      window.addEventListener('resize', queue);
      window.addEventListener('orientationchange', queue);
      vv?.addEventListener('resize', queue);
      vv?.addEventListener('scroll', queue);
    }

    function start() {
      fetch(apiBase + '/v1/widget-config', { headers: { 'x-api-key': apiKey! }, credentials: 'omit' })
        .then((r) => (r.ok ? (r.json() as Promise<WidgetConfig>) : Promise.reject()))
        .then((c) => {
          if (!destroyed && /^#[0-9a-f]{6}$/i.test(c.primaryColor)) render(c);
        })
        .catch(() => undefined); // Wrong key, blocked origin, API down: render nothing.
    }

    // Wait for the host page to finish its own work first, then for an idle moment.
    const idle = () => {
      const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, o: { timeout: number }) => void }).requestIdleCallback;
      if (ric) ric(start, { timeout: 4000 });
      else setTimeout(start, 200);
    };
    if (document.readyState === 'complete') idle();
    else window.addEventListener('load', idle, { once: true });
  } catch {
    /* never throw into the host page */
  }
})();
