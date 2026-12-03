/**
 * The look of every email we send, matching the admin panel: white page, near-black ink, hairline borders, a solid
 * black button, no colour. Email clients ignore stylesheets and mangle modern layout, so this is a centred table with
 * inline styles only, and it stays light even where a client would otherwise invert colours.
 *
 * Colours are the panel's own variables (frontend/src/app/globals.css, light theme).
 */
export const mail = {
  bg: '#f4f4f6', // the page behind the card (the panel's surface-2)
  card: '#ffffff',
  ink: '#0f0f12',
  text: '#35353c',
  muted: '#65656f',
  border: '#e6e6ea',
  borderStrong: '#cfcfd6',
  soft: '#f4f4f6',
} as const;

const FONT = "Inter,-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
export const BRAND = 'Support Assistant';

export const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** A solid black button. Table-based so it renders as a button in Outlook too. */
export function button(label: string, url: string): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0"><tr><td style="background:${mail.ink};border-radius:6px">
<a href="${esc(url)}" style="display:inline-block;padding:12px 22px;font:600 14.5px/1 ${FONT};color:#ffffff;text-decoration:none;border-radius:6px">${esc(label)}</a>
</td></tr></table>`;
}

/** A labelled block of text on a light-grey field, with a black rule on the left. */
export function panel(title: string, bodyHtml: string): string {
  return `<div style="margin:22px 0 0">
<div style="font:600 12px/1 ${FONT};letter-spacing:.06em;text-transform:uppercase;color:${mail.muted};margin:0 0 8px">${esc(title)}</div>
<div style="white-space:pre-wrap;background:${mail.soft};border-left:3px solid ${mail.ink};padding:12px 14px;font:14.5px/1.55 ${FONT};color:${mail.ink}">${bodyHtml}</div>
</div>`;
}

export function paragraph(html: string, opts: { muted?: boolean } = {}): string {
  return `<p style="margin:0 0 14px;font:${opts.muted ? '13px' : '15px'}/1.6 ${FONT};color:${opts.muted ? mail.muted : mail.text}">${html}</p>`;
}

/**
 * Wraps content in the shared frame: a wordmark header, the content, and a quiet footer.
 * `preheader` is the grey preview line some inboxes show beside the subject.
 */
export function shell(opts: { heading: string; content: string; preheader?: string; footer?: string }): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light"><title>${esc(opts.heading)}</title></head>
<body style="margin:0;padding:0;background:${mail.bg};-webkit-text-size-adjust:100%">
${opts.preheader ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:${mail.bg}">${esc(opts.preheader)}</div>` : ''}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${mail.bg}"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;background:${mail.card};border:1px solid ${mail.border};border-radius:8px">
<tr><td style="padding:22px 32px;border-bottom:1px solid ${mail.border};font:700 15px/1 ${FONT};letter-spacing:-.01em;color:${mail.ink}">${BRAND}</td></tr>
<tr><td style="padding:32px">
<h1 style="margin:0 0 16px;font:600 22px/1.3 ${FONT};letter-spacing:-.02em;color:${mail.ink}">${esc(opts.heading)}</h1>
${opts.content}
</td></tr>
${opts.footer ? `<tr><td style="padding:18px 32px;border-top:1px solid ${mail.border};font:12.5px/1.6 ${FONT};color:${mail.muted}">${opts.footer}</td></tr>` : ''}
</table>
</td></tr></table>
</body></html>`;
}
