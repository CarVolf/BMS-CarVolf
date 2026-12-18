import { strToU8, zipSync } from "fflate";

/*
 * A small .xlsx (Office Open XML) writer for import templates: text cells, a bold header row,
 * column widths, text-formatted columns, hidden sheets, workbook names and data validation
 * (dropdown lists and input hints). Nothing else: no formulas, dates or merged cells.
 *
 * Plain CSV can't carry a dropdown, so templates whose cells must match a master list (brands,
 * categories) are written here and read back by the import, which takes the first sheet.
 */

export type XlsxValidation = {
  /** Cell range, e.g. "D2:D2001". */
  sqref: string;
  /** Allowed values typed into the rule (at most 255 characters in all), or a workbook name / range such as "Brands". */
  list?: string[] | { range: string };
  /** Input message shown when the cell is selected. Title at most 32 characters, text at most 255. */
  prompt?: { title: string; text: string };
  /** Stop message when the value isn't in the list. Title at most 32 characters, text at most 225. */
  error?: { title: string; text: string };
};

export type XlsxSheet = {
  /** At most 31 characters, none of : \ / ? * [ ]. */
  name: string;
  rows: string[][];
  /** Hidden sheets hold lists the visible ones refer to. The first sheet is always shown. */
  hidden?: boolean;
  /** First row bold and frozen. */
  header?: boolean;
  /** Column widths in characters, by column index. */
  widths?: number[];
  /** Columns (by index) formatted as text, so Excel keeps "0401" and "BOS-01" as typed. */
  textColumns?: number[];
  validations?: XlsxValidation[];
};

export type XlsxWorkbook = {
  sheets: XlsxSheet[];
  /** Workbook names, e.g. { name: "Brands", ref: "Lists!$B$2:$B$40" }. */
  names?: { name: string; ref: string }[];
};

const INLINE_LIST_LIMIT = 255;

/** Escape text for XML, dropping control characters XML 1.0 can't hold. */
export function xmlEscape(s: string): string {
  return s
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** 0 → A, 25 → Z, 26 → AA. */
export function columnLetter(index: number): string {
  let n = index + 1;
  let s = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/** A sheet name as a formula reference: quoted when it isn't a plain word. */
export const sheetRef = (name: string) => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? name : `'${name.replace(/'/g, "''")}'`);

/** The formula1 of an inline list: "a,b,c". Excel splits on commas and allows 255 characters. */
function inlineList(values: string[]): string {
  if (values.some((v) => v.includes(",") || v.includes('"'))) throw new Error("Inline dropdown values can't contain commas or quotes. Use a range instead.");
  const f = `"${values.join(",")}"`;
  if (f.length > INLINE_LIST_LIMIT) throw new Error("Inline dropdown is longer than 255 characters. Use a range instead.");
  return f;
}

/** Cell styles in styles.xml: 0 plain, 1 bold, 2 text format. */
const STYLE = { plain: 0, bold: 1, text: 2 } as const;

const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts>
<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

function sheetXml(sheet: XlsxSheet, selected: boolean, str: (s: string) => number): string {
  const text = new Set(sheet.textColumns ?? []);
  const width = Math.max(sheet.widths?.length ?? 0, ...sheet.rows.map((r) => r.length), text.size ? Math.max(...text) + 1 : 0);
  const cols: string[] = [];
  for (let c = 0; c < width; c++) {
    const w = sheet.widths?.[c];
    if (w === undefined && !text.has(c)) continue;
    cols.push(`<col min="${c + 1}" max="${c + 1}" width="${w ?? 12}"${w !== undefined ? ' customWidth="1"' : ""}${text.has(c) ? ` style="${STYLE.text}"` : ""}/>`);
  }
  const rows = sheet.rows
    .map((r, ri) => {
      const cells = r
        .map((v, ci) => {
          if (v === "") return "";
          const s = ri === 0 && sheet.header ? STYLE.bold : text.has(ci) ? STYLE.text : STYLE.plain;
          return `<c r="${columnLetter(ci)}${ri + 1}" t="s"${s ? ` s="${s}"` : ""}><v>${str(v)}</v></c>`;
        })
        .join("");
      return `<row r="${ri + 1}">${cells}</row>`;
    })
    .join("");
  const pane = sheet.header ? '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/>' : "";
  const dv = (sheet.validations ?? []).map((v) => {
    const attrs = [
      v.list ? 'type="list"' : "",
      'allowBlank="1"',
      v.prompt ? `showInputMessage="1" promptTitle="${xmlEscape(v.prompt.title)}" prompt="${xmlEscape(v.prompt.text)}"` : "",
      v.list ? `showErrorMessage="1" errorStyle="stop"${v.error ? ` errorTitle="${xmlEscape(v.error.title)}" error="${xmlEscape(v.error.text)}"` : ""}` : "",
      `sqref="${v.sqref}"`,
    ].filter(Boolean);
    const f = v.list ? `<formula1>${xmlEscape(Array.isArray(v.list) ? inlineList(v.list) : v.list.range)}</formula1>` : "";
    return `<dataValidation ${attrs.join(" ")}>${f}</dataValidation>`;
  });
  return [
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet ${NS}>`,
    `<sheetViews><sheetView workbookViewId="0"${selected ? ' tabSelected="1"' : ""}>${pane}</sheetView></sheetViews>`,
    '<sheetFormatPr defaultRowHeight="15"/>',
    cols.length ? `<cols>${cols.join("")}</cols>` : "",
    `<sheetData>${rows}</sheetData>`,
    dv.length ? `<dataValidations count="${dv.length}">${dv.join("")}</dataValidations>` : "",
    '<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>',
    "</worksheet>",
  ].join("");
}

/** Build the workbook as .xlsx bytes. */
export function buildXlsx(book: XlsxWorkbook): Uint8Array {
  if (!book.sheets.length) throw new Error("A workbook needs a sheet.");
  if (book.sheets[0]!.hidden) throw new Error("The first sheet can't be hidden.");
  const strings: string[] = [];
  const index = new Map<string, number>();
  const str = (s: string) => {
    let i = index.get(s);
    if (i === undefined) {
      i = strings.length;
      strings.push(s);
      index.set(s, i);
    }
    return i;
  };
  const files: Record<string, Uint8Array> = {};
  book.sheets.forEach((sheet, i) => {
    files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(sheetXml(sheet, i === 0, str));
  });
  const n = book.sheets.length;
  const sheetTypes = book.sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("");
  files["[Content_Types].xml"] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${sheetTypes}<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>`,
  );
  files["_rels/.rels"] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
  );
  const sheets = book.sheets.map((s, i) => `<sheet name="${xmlEscape(s.name)}" sheetId="${i + 1}"${s.hidden ? ' state="hidden"' : ""} r:id="rId${i + 1}"/>`).join("");
  const names = book.names?.length ? `<definedNames>${book.names.map((d) => `<definedName name="${xmlEscape(d.name)}">${xmlEscape(d.ref)}</definedName>`).join("")}</definedNames>` : "";
  files["xl/workbook.xml"] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook ${NS}><bookViews><workbookView activeTab="0"/></bookViews><sheets>${sheets}</sheets>${names}</workbook>`,
  );
  const rels = book.sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("");
  files["xl/_rels/workbook.xml.rels"] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}<Relationship Id="rId${n + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId${n + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>`,
  );
  files["xl/styles.xml"] = strToU8(STYLES_XML);
  // Written last: the sheets above fill the string table.
  files["xl/sharedStrings.xml"] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${strings.length}" uniqueCount="${strings.length}">${strings.map((s) => `<si><t xml:space="preserve">${xmlEscape(s)}</t></si>`).join("")}</sst>`,
  );
  return zipSync(files, { level: 6, mtime: new Date("2026-01-01T00:00:00Z") });
}
