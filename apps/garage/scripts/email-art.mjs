// Draws the email illustrations (public/email/*.png) from the SVGs below.
// Email apps can't show SVG (Gmail drops it), so each is written out as a 2x PNG.
// Run: node scripts/email-art.mjs   — then commit the PNGs. Tints match EMAIL_THEMES in
// packages/core/src/server/email/layout.ts; change both together.
//
// One world for every email, after the sign-in picture: the white garage with its open bays, red
// lifts and a CarVolf-blue car. Each scene shows what that email is about. The
// theme colours only the sky, the ground and the badge. No words and no logo: the header has it.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

const THEMES = {
  blue: { accent: "#1C70D4", mid: "#CFE1F8", tint: "#EAF2FC" },
  green: { accent: "#15803D", mid: "#CBE9D4", tint: "#E8F5EC" },
  amber: { accent: "#B45309", mid: "#FBE0B8", tint: "#FEF3E2" },
  teal: { accent: "#0F766E", mid: "#C6E8E2", tint: "#E6F4F1" },
  orange: { accent: "#C2410C", mid: "#FAD8C5", tint: "#FDEEE6" },
};
const W = "#FFFFFF", INK = "#1F2530", STEEL = "#3A4353", LINE = "#DDE2EA", SOFT = "#EEF1F5", GREY = "#AEB7C4";
const BLUE = "#1C70D4", DEEP = "#134F98", SKY = "#8DB8EC", RED = "#FF1619", DARKRED = "#C40F12", YELLOW = "#FFC53D";

const rect = (x, y, w, h, fill, r = 0, extra = "") => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" ${extra}/>`;
const bars = (x, y, widths, gap, fill = LINE, h = 6) => widths.map((w, i) => rect(x, y + i * gap, w, h, fill, h / 2)).join("");
const tick = (cx, cy, r, stroke = W) => `<path d="M${cx - r * 0.42} ${cy + r * 0.04}L${cx - r * 0.1} ${cy + r * 0.34}L${cx + r * 0.46} ${cy - r * 0.3}" fill="none" stroke="${stroke}" stroke-width="${r * 0.22}" stroke-linecap="round" stroke-linejoin="round"/>`;
const seal = (cx, cy, r, fill) => `<circle cx="${cx}" cy="${cy}" r="${r + 5}" fill="${W}"/><circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}"/>${tick(cx, cy, r)}`;
const rupee = (x, y, s, stroke) => `<path transform="translate(${x} ${y}) scale(${s})" d="M0 0H16M0 6H16M3 0C14 0 14 12 3 12H0L12 24" fill="none" stroke="${stroke}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>`;
const star = (cx, cy, r, fill) => `<polygon points="${Array.from({ length: 10 }, (_, i) => { const a = (Math.PI / 5) * i - Math.PI / 2, q = i % 2 ? r * 0.46 : r; return `${(cx + q * Math.cos(a)).toFixed(1)},${(cy + q * Math.sin(a)).toFixed(1)}`; }).join(" ")}" fill="${fill}" stroke="${fill}" stroke-width="3" stroke-linejoin="round"/>`;
/** The brand stripe's shape: blue bar, blue block, red blocks. */
const stripe = (x, y, w, h = 5) => rect(x, y, w, h, BLUE) + rect(x + w + 3, y, h, h, BLUE) + [0, 1, 2].map((i) => rect(x + w + 3 + (i + 1) * (h + 3), y, h, h, RED)).join("");

/** Ground from y=196. No floor line: the email's brand stripe runs right under the picture. */
const ground = (c) => rect(0, 196, 600, 44, c.mid);
const shadow = (cx, w, y = 199) => `<ellipse cx="${cx}" cy="${y}" rx="${w / 2}" ry="5" fill="${INK}" opacity=".16"/>`;
const tree = (x, s = 1) => `<g transform="translate(${x} 196) scale(${s})">${rect(-2, -10, 4, 10, STEEL)}<path d="M0 -58L15 -28H8L18 -8H-18L-8 -28H-15Z" fill="#3F9A63"/><path d="M0 -58L15 -28H8L18 -8H0Z" fill="#2F7D4E"/></g>`;

/** A two-post lift, arms at `at`. */
const lift = (x, w, top, at) => [x, x + w - 9].map((px) => rect(px, top, 9, 196 - top, RED, 2) + rect(px + 6, top, 3, 196 - top, DARKRED) + rect(px - 5, 191, 19, 5, INK, 1)).join("") + (at ? rect(x, at, w, 6, INK, 2) + rect(x - 2, at - 5, 13, 16, STEEL, 2) + rect(x + w - 11, at - 5, 13, 16, STEEL, 2) : "");

/** An open bay: dark inside, strip lights, a tool cabinet. `open` 0 to 1 is how far the shutter is up. */
function bay(x, w, top, open = 1, inside = "") {
  const h = 196 - top, down = Math.min(h, Math.round(h * (1 - open)) + 10);
  const slats = Array.from({ length: Math.ceil(down / 9) }, (_, i) => rect(x, top + i * 9, w, 1.5, GREY)).join("");
  return `<g>${rect(x - 4, top - 4, w + 8, h + 4, STEEL, 2)}${rect(x, top, w, h, "#2B3342")}
    ${open > 0.3 ? `${rect(x + w * 0.12, top + 18, w * 0.3, 3, "#FFF3D1", 1.5)}${rect(x + w * 0.56, top + 18, w * 0.3, 3, "#FFF3D1", 1.5)}${rect(x, 186, w, 10, "#404A5C")}` : ""}${inside}
    ${rect(x, top, w, down, "#D3D9E2")}${slats}${rect(x, top + down - 3, w, 4, STEEL)}</g>`;
}
const cabinet = (x, y = 196) => `${rect(x, y - 38, 30, 35, RED, 2)}${[0, 1, 2].map((i) => rect(x + 3, y - 34 + i * 10, 24, 7, DARKRED, 1) + rect(x + 10, y - 32 + i * 10, 10, 2, W, 1)).join("")}<circle cx="${x + 6}" cy="${y - 2}" r="3" fill="${INK}"/><circle cx="${x + 24}" cy="${y - 2}" r="3" fill="${INK}"/>`;

/** The garage: white panelled walls, dark roof line, the stripe as its sign. `bays` are drawn on it. */
const garage = (x, w, top, bays, sign = x + w / 2 - 42) => `${rect(x, top, w, 196 - top, W)}${[0.25, 0.5, 0.75].map((f) => rect(x + w * f, top + 8, 1, 188 - top, SOFT)).join("")}
  ${rect(x - 6, top - 4, w + 12, 9, INK, 1)}${rect(x, top + 5, w, 3, LINE)}${stripe(sign, top + 19, 56, 6)}${bays}`;

/** The car, side view, facing right. 206 wide; wheels stand on y=0. */
const car = (x, y = 197, s = 1, body = BLUE, dark = DEEP) => `<g transform="translate(${x} ${y}) scale(${s}) translate(0 -74)">
  <path d="M7 60L6 43Q6 34 12 30L34 10Q40 4 51 3L103 3Q114 3 122 9L146 29L184 34Q199 37 202 48L203 60Q203 64 198 64H12Q7 64 7 60Z" fill="${body}"/>
  <path d="M6.500 50H202.500L203 60Q203 64 198 64H12Q7 64 7 60Z" fill="${dark}"/>
  <path d="M29 29L43 15Q46 12 52 12H78V29Z" fill="${INK}"/><path d="M84 12H102Q110 12 116 16L133 29H84Z" fill="${INK}"/>
  <path d="M47 15H60L46 29H33Z" fill="${W}" opacity=".18"/><path d="M96 12H104L92 29H84V28Z" fill="${W}" opacity=".18"/>
  <path d="M14 34Q80 30 146 34" fill="none" stroke="${W}" stroke-width="1.500" opacity=".45"/>
  <path d="M81 32V58" stroke="${dark}" stroke-width="1.500"/><path d="M139 33L141 46" stroke="${dark}" stroke-width="1.500"/>
  ${rect(66, 37, 11, 3, W, 1.5, 'opacity=".7"')}${rect(122, 37, 11, 3, W, 1.5, 'opacity=".7"')}
  <path d="M184 37L198 42L199 47L186 45Z" fill="#FFF3D1"/><path d="M7 36L15 34V44H6.500Z" fill="${RED}"/>${rect(130, 24, 9, 6, dark, 2)}
  ${[46, 160].map((cx) => `<path d="M${cx - 22} 64A22 22 0 0 1 ${cx + 22} 64Z" fill="${INK}"/><circle cx="${cx}" cy="58" r="17" fill="${INK}"/><circle cx="${cx}" cy="58" r="11" fill="${LINE}"/>${[0, 72, 144, 216, 288].map((a) => `<path d="M${cx} 58V48.500" stroke="${STEEL}" stroke-width="3" transform="rotate(${a} ${cx} 58)"/>`).join("")}<circle cx="${cx}" cy="58" r="3" fill="${INK}"/>`).join("")}
</g>`;

/** A sheet of paper with its own soft shadow. */
const paper = (x, y, w, h, inner, torn = false) => {
  const n = 8, z = w / n;
  const edge = torn ? `L${x + w} ${y + h}${Array.from({ length: n }, (_, i) => `L${x + w - (i + 0.5) * z} ${y + h - 7}L${x + w - (i + 1) * z} ${y + h}`).join("")}Z` : `V${y + h}H${x}Z`;
  return `<path transform="translate(5 6)" d="M${x} ${y}H${x + w}${edge}" fill="${INK}" opacity=".10"/><path d="M${x} ${y}H${x + w}${edge}" fill="${W}"/>${inner}`;
};
const clipboard = (x, y, w, h, inner) => `${rect(x + 5, y + 6, w, h, INK, 9, 'opacity=".12"')}${rect(x, y, w, h, INK, 9)}${rect(x + 8, y + 12, w - 16, h - 20, W, 3)}${rect(x + w / 2 - 20, y - 7, 40, 16, GREY, 4)}${rect(x + w / 2 - 6, y - 12, 12, 9, GREY, 4)}${inner}`;
/** A car key: black fob, steel blade, blue tag. */
const key = (x, y, a, s = 1) => `<g transform="translate(${x} ${y}) rotate(${a}) scale(${s})">${rect(30, -5, 46, 10, GREY, 2)}<path d="M50 5V10H56V5M62 5V9H68V5" fill="${GREY}"/>${rect(-22, -16, 56, 32, INK, 12)}${rect(-8, -8, 11, 7, STEEL, 2)}${rect(-8, 2, 11, 7, STEEL, 2)}${rect(9, -8, 14, 17, BLUE, 3)}<circle cx="-22" cy="0" r="8" fill="none" stroke="${GREY}" stroke-width="3.500"/></g>`;

const ART = {
  // Join the garage: the bay is open, and here is your badge.
  invite: ["teal", (c) => `${ground(c)}${tree(42, 1)}${tree(78, 0.72)}
    ${garage(112, 270, 52, bay(132, 104, 96, 1, lift(150, 68, 118)) + bay(256, 104, 96, 1, cabinet(316)), 205)}
    <path d="M452 0L470 62M508 0L490 62" stroke="${BLUE}" stroke-width="9"/>${rect(470, 54, 20, 14, GREY, 3)}
    ${rect(430, 70, 108, 136, INK, 12, 'opacity=".12"')}${rect(426, 66, 108, 136, W, 12)}<path d="M426 78A12 12 0 0 1 438 66H522A12 12 0 0 1 534 78V94H426Z" fill="${BLUE}"/>${rect(464, 74, 32, 6, W, 3)}
    <circle cx="480" cy="130" r="25" fill="${c.mid}"/><circle cx="480" cy="122" r="10" fill="${INK}"/><path d="M462 147Q464 134 480 134Q496 134 498 147A25 25 0 0 1 462 147Z" fill="${BLUE}"/>
    ${rect(448, 166, 64, 7, INK, 3.5)}${rect(458, 180, 44, 6, GREY, 3)}`],

  // The CarVolf console, on a desk.
  console: ["teal", (c) => `${rect(0, 196, 600, 44, c.mid)}${rect(70, 192, 460, 9, INK, 2)}${rect(104, 201, 9, 39, STEEL)}${rect(487, 201, 9, 39, STEEL)}
    ${rect(272, 168, 56, 20, GREY)}${rect(246, 185, 108, 7, STEEL, 3)}${rect(172, 28, 256, 146, INK, 10)}${rect(180, 36, 240, 130, "#F6F8F9", 3)}
    ${rect(180, 36, 54, 130, INK, 3)}${stripe(188, 46, 14, 3)}${rect(186, 60, 42, 10, BLUE, 3)}${bars(190, 80, [30, 24, 32, 26, 20], 14, STEEL, 4)}
    ${[0, 1, 2, 3].map((i) => rect(242 + i * 43, 46, 38, 28, W, 3) + rect(247 + i * 43, 52, 18, 3, GREY, 1.5) + rect(247 + i * 43, 60, 26, 7, i === 1 ? BLUE : INK, 2)).join("")}
    ${rect(242, 82, 100, 76, W, 3)}${[18, 30, 24, 42, 36, 54].map((h, i) => rect(251 + i * 15, 152 - h, 9, h, i === 5 ? BLUE : SKY, 2)).join("")}
    ${rect(350, 82, 62, 76, W, 3)}<circle cx="381" cy="114" r="18" fill="none" stroke="${LINE}" stroke-width="9"/><circle cx="381" cy="114" r="18" fill="none" stroke="${c.accent}" stroke-width="9" stroke-dasharray="80 114" transform="rotate(-90 381 114)"/>${rect(364, 146, 34, 4, GREY, 2)}
    ${key(468, 176, 0, 0.72)}${rect(110, 160, 30, 32, W, 4)}<path d="M110 168H102Q98 168 98 174V178Q98 184 104 184H110" fill="none" stroke="${W}" stroke-width="5"/>${rect(110, 172, 30, 6, RED)}`],

  // Locked out: the shutter is down, and the key is in your hand.
  password: ["blue", (c) => `${ground(c)}${garage(96, 408, 30, bay(136, 328, 74, 0), 258)}
    ${rect(246, 178, 108, 9, STEEL, 2)}
    <path d="M274 130V110Q274 82 300 82Q326 82 326 110V130" fill="none" stroke="${GREY}" stroke-width="12"/><path d="M274 130V110Q274 82 300 82" fill="none" stroke="${W}" stroke-width="3" opacity=".6"/>
    ${rect(258, 130, 92, 76, INK, 12, 'opacity=".18"')}${rect(254, 124, 92, 76, BLUE, 12)}<path d="M254 176H346V188A12 12 0 0 1 334 200H266A12 12 0 0 1 254 188Z" fill="${DEEP}"/><circle cx="300" cy="154" r="10" fill="${W}"/><path d="M296 156H304L307 178H293Z" fill="${W}"/>
    ${key(400, 164, 172, 1.05)}`],

  // News on the workshop's screen.
  update: ["blue", (c) => `${ground(c)}${rect(0, 0, 600, 196, "#F7FAFE")}${[100, 200, 300, 400, 500].map((x) => rect(x, 0, 1.5, 196, c.tint)).join("")}${rect(0, 0, 600, 12, INK)}
    ${rect(196, 12, 5, 22, STEEL)}${rect(399, 12, 5, 22, STEEL)}${rect(154, 32, 292, 124, INK, 8)}${rect(162, 40, 276, 108, "#F6F8F9", 3)}
    ${[0, 1, 2].map((i) => `${rect(172 + i * 88, 50, 80, 88, W, 4)}${rect(172 + i * 88, 50, 80, 6, [SKY, BLUE, "#22A35A"][i], 2)}${bars(180 + i * 88, 66, [44, 58], 10, LINE, 5)}`).join("")}
    ${car(181, 122, 0.3, SKY, BLUE)}${car(269, 122, 0.3)}${car(357, 122, 0.3)}
    <circle cx="440" cy="36" r="14" fill="${W}"/><circle cx="440" cy="36" r="10" fill="${RED}"/>
    ${rect(60, 152, 74, 5, INK, 1)}${rect(66, 157, 5, 39, STEEL)}${rect(123, 157, 5, 39, STEEL)}${rect(74, 134, 20, 18, RED, 2)}${rect(98, 140, 28, 12, GREY, 2)}
    ${cabinet(478)}${cabinet(514)}`],

  // Open for business: lit bays, a car outside, the approval seal.
  approved: ["green", (c) => `${ground(c)}${tree(36, 0.9)}${tree(560, 1)}${tree(530, 0.66)}
    ${garage(84, 380, 44, bay(108, 146, 90, 1, lift(134, 94, 108)) + bay(292, 146, 90, 1, cabinet(300)), 232)}
    ${shadow(368, 210)}${car(266, 198, 1)}${seal(464, 62, 30, c.accent)}`],

  // A price tag on the car.
  offer: ["amber", (c) => `${ground(c)}${shadow(210, 270)}${car(78, 198, 1.32)}
    <g transform="rotate(12 456 108)"><path transform="translate(5 6)" d="M404 78L430 46H520Q528 46 528 54V162Q528 170 520 170H430L404 138Z" fill="${INK}" opacity=".12"/><path d="M404 78L430 46H520Q528 46 528 54V162Q528 170 520 170H430L404 138Q400 132 400 126V90Q400 84 404 78Z" fill="${RED}"/>
      <circle cx="420" cy="108" r="7" fill="${W}"/><circle cx="452" cy="88" r="12" fill="none" stroke="${W}" stroke-width="8"/><circle cx="496" cy="130" r="12" fill="none" stroke="${W}" stroke-width="8"/><path d="M500 76L448 142" stroke="${W}" stroke-width="8" stroke-linecap="round"/></g>
    <path d="M249 141Q316 44 420 100" fill="none" stroke="${INK}" stroke-width="2.500" stroke-linecap="round"/>`],

  // The estimate: checked items, prices, a total to approve.
  estimate: ["blue", (c) => `${ground(c)}${shadow(142, 190)}${car(48, 198, 0.92)}
    ${clipboard(286, 24, 150, 184, [0, 1, 2, 3].map((i) => `${rect(304, 52 + i * 24, 14, 14, c.tint, 3)}${tick(311, 59 + i * 24, 7, BLUE)}${rect(326, 56 + i * 24, [46, 34, 52, 40][i], 6, LINE, 3)}${rect(394, 56 + i * 24, 26, 6, GREY, 3)}`).join("") + rect(302, 150, 118, 1.5, LINE) + rect(302, 162, 118, 26, BLUE, 5) + rupee(314, 167, 0.66, W) + rect(372, 172, 38, 7, W, 3.5))}
    <g transform="translate(486 58) rotate(28)">${rect(0, 0, 15, 92, BLUE, 3)}${rect(0, 0, 15, 14, RED, 3)}<path d="M0 92L7.500 112L15 92Z" fill="${INK}"/>${rect(10, 14, 5, 78, DEEP)}</g>`],

  // Inspected: the car is up on the lift, the estimate is waiting.
  inspected: ["blue", (c) => `${ground(c)}${rect(0, 0, 600, 196, "#F7FAFE")}${rect(0, 0, 600, 12, INK)}${rect(90, 24, 130, 5, YELLOW, 2.5)}${rect(300, 24, 130, 5, YELLOW, 2.5)}
    ${lift(96, 296, 44, 122)}${car(141, 123, 1)}
    ${cabinet(192)}${cabinet(228)}${rect(276, 172, 26, 24, STEEL, 3)}${rect(284, 156, 10, 16, GREY, 1)}${rect(272, 152, 34, 5, INK, 2)}
    ${clipboard(440, 58, 112, 144, [0, 1, 2].map((i) => `${rect(456, 84 + i * 22, 13, 13, c.tint, 3)}${tick(462.5, 90.500 + i * 22, 6.5, BLUE)}${rect(476, 88 + i * 22, [54, 40, 48][i], 6, LINE, 3)}`).join("") + rect(456, 156, 80, 24, BLUE, 5) + rupee(465, 161, 0.58, W) + rect(500, 165, 28, 6, W, 3))}`],

  // The bill, with its total.
  invoice: ["blue", (c) => `${ground(c)}${shadow(456, 200)}${car(360, 198, 0.95)}
    ${paper(120, 18, 168, 188, `${rect(120, 18, 168, 34, INK)}${stripe(134, 32, 34, 5)}${rect(246, 32, 28, 6, W, 3)}
      ${[0, 1, 2].map((i) => bars(136, 68 + i * 20, [[70, 54, 62][i]], 0, LINE) + rect(242, 68 + i * 20, 32, 6, GREY, 3)).join("")}${rect(136, 128, 138, 1.5, LINE)}${rect(204, 138, 30, 5, LINE, 2.5)}${rect(242, 138, 32, 5, GREY, 2.5)}
      ${rect(136, 156, 138, 30, BLUE, 5)}${rupee(148, 162, 0.74, W)}${rect(214, 168, 50, 8, W, 4)}`)}`],

  // Paid: the payment went through on the phone, the receipt comes out.
  receipt: ["green", (c) => `${ground(c)}
    ${paper(300, 28, 132, 178, `${stripe(316, 44, 28, 5)}${bars(316, 64, [84, 100, 66], 16)}${rect(316, 114, 100, 1.5, LINE)}${rupee(316, 126, 0.8, INK)}${rect(348, 132, 68, 9, INK, 4.5)}${bars(316, 160, [100], 0, GREY)}${[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((i) => rect(316 + i * 8.4, 174, [3, 5, 2, 4][i % 4], 16, INK)).join("")}`, true)}
    ${rect(181, 22, 104, 192, INK, 16, 'opacity=".14"')}${rect(176, 16, 104, 192, INK, 16)}${rect(183, 24, 90, 176, W, 10)}${rect(212, 28, 32, 6, INK, 3)}<circle cx="228" cy="88" r="28" fill="${c.accent}"/>${tick(228, 88, 28)}
    ${rupee(200, 130, 0.7, INK)}${rect(222, 134, 34, 8, INK, 4)}${bars(204, 156, [48], 0, LINE)}${rect(196, 174, 64, 14, c.tint, 4)}
    ${key(492, 180, -8, 0.9)}`],

  // Driving in.
  checkin: ["orange", (c) => `${ground(c)}${tree(566, 0.95)}
    ${garage(262, 270, 34, bay(290, 214, 82, 1, cabinet(430) + cabinet(466)), 354)}
    ${shadow(262, 210)}${car(156, 198, 1.08)}
    ${[[152, 140, 26], [146, 156, 34], [152, 172, 22]].map(([x, y, w]) => rect(x - w, y, w, 5, c.accent, 2.5, 'opacity=".45"')).join("")}
    ${rect(28, 56, 92, 40, BLUE, 5)}${rect(70, 96, 7, 100, STEEL)}<path d="M44 76H98M84 64L98 76L84 88" fill="none" stroke="${W}" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>`],

  // Done: out of the bay, gleaming, key ready.
  ready: ["green", (c) => `${ground(c)}${tree(34, 0.9)}${garage(70, 250, 44, bay(96, 198, 90, 1, lift(120, 150, 106)), 152)}
    ${shadow(332, 280)}${car(196, 198, 1.34)}
    ${[[250, 92, 9], [420, 112, 7], [214, 124, 6]].map(([x, y, s]) => `<path d="M${x} ${y - s}Q${x} ${y} ${x + s} ${y}Q${x} ${y} ${x} ${y + s}Q${x} ${y} ${x - s} ${y}Q${x} ${y} ${x} ${y - s}Z" fill="${W}" stroke="${W}" stroke-width="2"/>`).join("")}
    ${seal(446, 62, 28, c.accent)}${key(508, 128, 62, 1)}`],

  // Rate your visit, on the car's number plate.
  rating: ["amber", (c) => `${ground(c)}
    <path d="M96 240V150Q96 116 128 108L168 40Q176 26 196 24H404Q424 26 432 40L472 108Q504 116 504 150V240Z" fill="${BLUE}"/><path d="M188 48Q192 40 202 40H398Q408 40 412 48L442 102H158Z" fill="${INK}"/><path d="M214 40H262L222 102H172Z" fill="${W}" opacity=".14"/>
    <path d="M96 188H504V240H96Z" fill="${DEEP}"/><path d="M108 126L170 132V152L112 158Q106 142 108 126Z" fill="${RED}"/><path d="M492 126L430 132V152L488 158Q494 142 492 126Z" fill="${RED}"/>${rect(170, 138, 260, 5, DEEP)}
    ${rect(165, 156, 270, 62, INK, 9)}${rect(169, 160, 262, 54, W, 6)}${rect(169, 160, 16, 54, BLUE, 5)}${[0, 1, 2, 3, 4].map((i) => star(216 + i * 46, 188, 17, YELLOW)).join("")}`],
};

const out = path.join(process.cwd(), "public/email");
await mkdir(out, { recursive: true });
for (const [name, [theme, draw]] of Object.entries(ART)) {
  const c = THEMES[theme];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="240" viewBox="0 0 600 240">${rect(0, 0, 600, 240, c.tint)}${draw(c)}</svg>`;
  await writeFile(path.join(out, `${name}.png`), await sharp(Buffer.from(svg), { density: 144 }).resize(1200, 480).png({ compressionLevel: 9, palette: true, colours: 128 }).toBuffer());
  console.log(`public/email/${name}.png (${theme})`);
}

// The brand stripe under each email's header (scripts/email-art/line.svg), cut into pieces so it
// can run the card's full width without changing shape: the tapered ends and the four blocks keep
// their size, and only the plain blue bars between them stretch. Drawn at 4x (the artboard is
// 163 × 8; emails show it 16 px tall); the layout puts the pieces side by side.
const line = await readFile(path.join(process.cwd(), "scripts/email-art/line.svg"));
const full = await sharp(line, { density: 1200 }).resize(652, 32, { fit: "fill" }).png().toBuffer();
const PIECES = {
  "line-left": { left: 0, width: 48 }, // left end, tapering down (artboard x 0–12)
  "line-bar": { left: 200, width: 4 }, // a slice of plain bar, stretched by the layout
  "line-blocks": { left: 386, width: 128 }, // the four blocks with their gaps (x 96.5–128.5)
  "line-right": { left: 600, width: 52 }, // right end (x 150–163)
};
for (const [name, area] of Object.entries(PIECES)) {
  await writeFile(path.join(out, `${name}.png`), await sharp(full).extract({ ...area, top: 0, height: 32 }).png({ compressionLevel: 9 }).toBuffer());
  console.log(`public/email/${name}.png (brand stripe piece)`);
}
