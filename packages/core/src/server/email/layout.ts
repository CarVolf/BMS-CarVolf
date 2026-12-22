import "server-only";

/*
 * One layout for every email CarVolf sends: account emails (CarVolf branded) and customer
 * emails (the garage's name and icon, "Powered by CarVolf" at the bottom).
 *
 * Email apps ignore stylesheets and CSS variables, so this is table-based HTML with inline
 * styles and hex colours: the design system's tokens written out (CarVolf blue #1C70D4, ink,
 * hairlines). Everything from a garage or customer is HTML-escaped. Every email also gets a
 * plain-text version built from the same parts.
 */

const C = {
  page: "#F4F5F7",
  card: "#FFFFFF",
  ink: "#111827",
  sub: "#4B5563",
  muted: "#6B7280",
  line: "#E5E7EB",
  soft: "#F9FAFB",
  blue: "#1C70D4",
  font: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
};

/**
 * Colour per kind of email: the button, links, label and the tinted band behind the illustration.
 * Accents pass AA (4.5:1) with white button text. scripts/email-art.mjs draws with the same colours.
 */
export const EMAIL_THEMES = {
  blue: { accent: "#1C70D4", tint: "#EAF2FC", line: "#BBD5F5" },
  green: { accent: "#15803D", tint: "#E8F5EC", line: "#BBE5C8" },
  amber: { accent: "#B45309", tint: "#FEF3E2", line: "#FAD9A8" },
  teal: { accent: "#0F766E", tint: "#E6F4F1", line: "#B5E3DC" },
  orange: { accent: "#C2410C", tint: "#FDEEE6", line: "#F9CDB4" },
} as const;
export type EmailTheme = (typeof EMAIL_THEMES)[keyof typeof EMAIL_THEMES];

/** Illustrations in public/email (drawn by scripts/email-art.mjs) and the colour each one sets. */
export const EMAIL_ART = {
  invite: "teal",
  password: "blue",
  update: "blue",
  approved: "green",
  offer: "amber",
  estimate: "blue",
  invoice: "blue",
  receipt: "green",
  checkin: "orange",
  ready: "green",
  rating: "amber",
} as const satisfies Record<string, keyof typeof EMAIL_THEMES>;
export type EmailArt = keyof typeof EMAIL_ART;

export function esc(v: string | number | null | undefined): string {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Who the email is from, shown at the top and in the footer. */
export type EmailBrand = {
  name: string;
  /** Absolute URL of the logo or garage icon (PNG/JPG work everywhere; SVG doesn't in Gmail). */
  logoUrl: string | null;
  /** Logo height in px; 40 unless set. The CarVolf logo is tall, so it needs more to be readable. */
  logoHeight?: number;
  /** Footer lines: address, phone, email. */
  footer: string[];
  /** Customer emails show "Powered by CarVolf" under the garage's footer. */
  poweredBy: boolean;
  /**
   * Absolute URL of the folder holding the brand stripe pieces (public/email/line-*.png), drawn
   * under the header.
   */
  stripeBase?: string | null;
};

export type EmailBlock =
  | { kind: "text"; text: string }
  | { kind: "details"; rows: [label: string, value: string][] }
  | { kind: "lines"; head: [string, string, string]; rows: [string, string, string][]; totals: [label: string, value: string, strong?: boolean][] }
  | { kind: "note"; text: string }
  | { kind: "code"; label: string; code: string };

export type EmailContent = {
  subject: string;
  /** Illustration at the top (absolute URL to its PNG); sets the email's colour. */
  art?: { name: EmailArt; url: string };
  /** Short label above the heading in the theme colour: "Invoice", "Job Update". */
  eyebrow?: string;
  /** Inbox preview line (hidden in the body). */
  preheader: string;
  heading: string;
  greeting?: string;
  blocks: EmailBlock[];
  cta?: { label: string; url: string };
  /** Small print under the button: link expiry, "didn't ask for this?" */
  after?: string;
  /** Sign-off under the message: a few lines of text and an image (absolute URL, shown size). */
  signature?: { text: string | null; image: { url: string; width: number; height: number } | null };
};

export type RenderedEmail = { subject: string; html: string; text: string };

const p = (text: string, style = "") =>
  `<p style="margin:0 0 16px;font-size:15px;line-height:24px;color:${C.ink};${style}">${esc(text).replace(/\n/g, "<br>")}</p>`;

function blockHtml(b: EmailBlock, t: EmailTheme): string {
  switch (b.kind) {
    case "text":
      return p(b.text);
    case "note":
      return `<div style="margin:0 0 16px;padding:12px 16px;background:${t.tint};border-left:3px solid ${t.accent};border-radius:8px;font-size:14px;line-height:22px;color:${C.sub}">${esc(b.text).replace(/\n/g, "<br>")}</div>`;
    case "code":
      return `<div style="margin:0 0 16px;text-align:center"><div style="font-size:13px;color:${C.muted};margin-bottom:6px">${esc(b.label)}</div><div style="display:inline-block;padding:12px 22px;background:${t.tint};border:1px dashed ${t.accent};border-radius:8px;font-family:Menlo,Consolas,monospace;font-size:24px;font-weight:700;letter-spacing:6px;color:${t.accent}">${esc(b.code)}</div></div>`;
    case "details":
      return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 16px;border:1px solid ${C.line};border-radius:8px;border-collapse:separate">${b.rows
        .map(
          ([label, value], i) =>
            `<tr><td style="padding:10px 14px;font-size:14px;color:${C.muted};background:${C.soft};${i ? `border-top:1px solid ${C.line};` : ""}width:42%">${esc(label)}</td><td style="padding:10px 14px;font-size:14px;color:${C.ink};font-weight:600;${i ? `border-top:1px solid ${C.line};` : ""}">${esc(value)}</td></tr>`,
        )
        .join("")}</table>`;
    case "lines":
      return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 16px;border-collapse:collapse">
<tr>${b.head.map((h, i) => `<td style="padding:8px 0;font-size:12px;font-weight:600;color:${t.accent};border-bottom:2px solid ${t.line};${i ? "text-align:right;" : ""}">${esc(h)}</td>`).join("")}</tr>
${b.rows.map((r) => `<tr>${r.map((c, i) => `<td style="padding:10px 0;font-size:14px;color:${C.ink};border-bottom:1px solid ${C.line};${i ? "text-align:right;white-space:nowrap;padding-left:12px;" : ""}">${esc(c)}</td>`).join("")}</tr>`).join("\n")}
${b.totals.map(([l, v, strong]) => `<tr><td colspan="2" style="padding:6px 0;font-size:14px;color:${strong ? C.ink : C.sub};text-align:right;${strong ? "font-weight:700;" : ""}">${esc(l)}</td><td style="padding:6px 0 6px 12px;font-size:14px;color:${C.ink};text-align:right;white-space:nowrap;${strong ? "font-weight:700;" : ""}">${esc(v)}</td></tr>`).join("\n")}
</table>`;
  }
}

function blockText(b: EmailBlock): string {
  switch (b.kind) {
    case "text":
    case "note":
      return b.text;
    case "code":
      return `${b.label}: ${b.code}`;
    case "details":
      return b.rows.map(([l, v]) => `${l}: ${v}`).join("\n");
    case "lines":
      return [...b.rows.map((r) => `${r[0]}  ${r[1]}  ${r[2]}`), ...b.totals.map(([l, v]) => `${l}: ${v}`)].join("\n");
  }
}

function signatureHtml(s: EmailContent["signature"]): string {
  if (!s || (!s.text && !s.image)) return "";
  const img = s.image ? `<img src="${esc(s.image.url)}" alt="Signature" width="${s.image.width}" height="${s.image.height}" style="display:block;width:${s.image.width}px;max-width:100%;height:auto;border:0;margin:8px 0 0">` : "";
  const text = s.text ? `<p style="margin:0;font-size:15px;line-height:24px;color:${C.ink}">${esc(s.text).replace(/\n/g, "<br>")}</p>` : "";
  // Sign-off first, the signature image under it.
  return `<div style="margin:0 0 20px">${text}${img}</div>`;
}

/** Build the HTML and plain-text email. */
export function renderEmail(brand: EmailBrand, c: EmailContent): RenderedEmail {
  const t: EmailTheme = EMAIL_THEMES[c.art ? EMAIL_ART[c.art.name] : "blue"];
  // The brand stripe across the card: its tapered ends and four blocks at their own size, the
  // plain blue bars between them stretched (80/20, as drawn), so the shape never changes.
  // Without it, a plain bar in the theme colour.
  const piece = (name: string, w: number | null) =>
    `<img src="${esc(`${brand.stripeBase}line-${name}.png`)}" alt="" ${w ? `width="${w}"` : ""} height="16" style="display:block;${w ? `width:${w}px;` : "width:100%;"}height:16px;border:0">`;
  const stripe = brand.stripeBase
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse"><tr>${[
        `<td width="24">${piece("left", 24)}</td>`,
        `<td width="80%">${piece("bar", null)}</td>`,
        `<td width="64">${piece("blocks", 64)}</td>`,
        `<td width="20%">${piece("bar", null)}</td>`,
        `<td width="26">${piece("right", 26)}</td>`,
      ]
        .join("")
        .replace(/<td /g, '<td style="padding:0;line-height:0;font-size:0" ')}</tr></table>`
    : `<div style="height:4px;background:${t.accent};line-height:4px;font-size:0">&nbsp;</div>`;
  const logoHeight = brand.logoHeight ?? 40;
  const logo = brand.logoUrl
    ? `<img src="${esc(brand.logoUrl)}" alt="${esc(brand.name)}" height="${logoHeight}" style="display:block;height:${logoHeight}px;width:auto;max-width:200px;border:0">`
    : `<span style="font-size:18px;font-weight:700;color:${C.ink}">${esc(brand.name)}</span>`;
  const button = c.cta
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 20px"><tr><td style="border-radius:8px;background:${t.accent}"><a href="${esc(c.cta.url)}" target="_blank" style="display:inline-block;padding:12px 22px;font-size:15px;font-weight:600;color:#FFFFFF;text-decoration:none;border-radius:8px">${esc(c.cta.label)}</a></td></tr></table>
<p style="margin:0 0 16px;font-size:13px;line-height:20px;color:${C.muted}">If the button doesn't work, open this link:<br><a href="${esc(c.cta.url)}" style="color:${t.accent};word-break:break-all">${esc(c.cta.url)}</a></p>`
    : "";
  const footer = brand.footer.filter(Boolean).map(esc).join("<br>");
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${esc(c.subject)}</title></head>
<body style="margin:0;padding:0;background:${C.page};font-family:${C.font};-webkit-text-size-adjust:100%">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(c.preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.page}"><tr><td align="center" style="padding:32px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px">
<tr><td style="padding:0 4px 16px">${logo}</td></tr>
<tr><td style="background:${C.card};border:1px solid ${C.line};border-radius:16px;overflow:hidden">
${
  c.art
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="background:${t.tint};padding:24px 16px 8px"><img src="${esc(c.art.url)}" alt="" width="280" height="154" style="display:block;width:280px;max-width:100%;height:auto;border:0"></td></tr></table>${stripe}`
    : stripe
}
<div style="padding:28px 28px 32px">
${c.eyebrow ? `<p style="margin:0 0 6px;font-size:13px;line-height:18px;font-weight:600;color:${t.accent}">${esc(c.eyebrow)}</p>` : ""}
<h1 style="margin:0 0 16px;font-size:22px;line-height:30px;font-weight:700;color:${C.ink}">${esc(c.heading)}</h1>
${c.greeting ? p(c.greeting) : ""}
${c.blocks.map((b) => blockHtml(b, t)).join("\n")}
${button}
${signatureHtml(c.signature)}
${c.after ? `<p style="margin:0;font-size:13px;line-height:20px;color:${C.muted}">${esc(c.after)}</p>` : ""}
</div>
</td></tr>
<tr><td style="padding:20px 4px 0;font-size:12px;line-height:18px;color:${C.muted}">
<strong style="color:${C.sub}">${esc(brand.name)}</strong>${footer ? `<br>${footer}` : ""}
${brand.poweredBy ? `<br><br>Powered by CarVolf` : ""}
</td></tr>
</table></td></tr></table></body></html>`;

  const text = [
    c.eyebrow,
    c.heading,
    "",
    c.greeting,
    "",
    ...c.blocks.flatMap((b) => [blockText(b), ""]),
    c.cta ? `${c.cta.label}: ${c.cta.url}` : "",
    c.signature?.text ? `\n${c.signature.text}\n` : "",
    c.after,
    "",
    "—",
    brand.name,
    ...brand.footer,
    brand.poweredBy ? "Powered by CarVolf" : "",
  ]
    .filter((l) => l !== undefined)
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return { subject: c.subject, html, text };
}
