import JSZip from "jszip";

export const downloadBlob = (filename: string, blob: Blob) => {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Revoking at once can cancel a large download.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
};

/** Adds " (2)", " (3)" ... to names that occur more than once, so no file replaces another one. */
export const zipTextFiles = (files: { name: string; text: string }[]): Promise<Blob> => {
  const zip = new JSZip();
  const taken = new Set<string>();
  for (const { name, text } of files) {
    const dot = name.lastIndexOf(".");
    const [base, extension] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
    let unique = name;
    // Windows does not tell upper and lower case apart.
    for (let n = 2; taken.has(unique.toLowerCase()); n++) unique = `${base} (${n})${extension}`;
    taken.add(unique.toLowerCase());
    zip.file(unique, text);
  }
  return zip.generateAsync({ type: "blob", compression: "DEFLATE" });
};

export type Cell = string | number | null;
export interface Sheet {
  name: string;
  columns: { title: string; width: number }[];
  rows: Cell[][];
}

const escapeXml = (text: string) =>
  text
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const columnName = (index: number): string =>
  (index >= 26 ? columnName(Math.floor(index / 26) - 1) : "") + String.fromCharCode(65 + (index % 26));

const cellXml = (value: Cell, reference: string, style = "") => {
  if (value === null || value === "") return "";
  return typeof value === "number"
    ? `<c r="${reference}"${style}><v>${value}</v></c>`
    : `<c r="${reference}"${style} t="inlineStr"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`;
};

const sheetXml = ({ columns, rows }: Sheet) => {
  const line = (cells: Cell[], row: number, style?: string) =>
    `<row r="${row}">${cells.map((cell, index) => cellXml(cell, `${columnName(index)}${row}`, style)).join("")}</row>`;
  const lastCell = `${columnName(columns.length - 1)}${rows.length + 1}`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${columns
    .map(({ width }, index) => `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`)
    .join("")}</cols><sheetData>${line(columns.map((column) => column.title), 1, ' s="1"')}${rows
    .map((row, index) => line(row, index + 2))
    .join("")}</sheetData><autoFilter ref="A1:${lastCell}"/></worksheet>`;
};

/**
 * Writes a plain .xlsx file. Unlike CSV it keeps student ids as text, opens in Excel and WPS without
 * garbled Chinese, and a name that starts with "=" can never run as a formula.
 */
export const buildWorkbook = (sheets: Sheet[]): Promise<Blob> => {
  const zip = new JSZip();
  const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const relationships = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const packageRelationships = "http://schemas.openxmlformats.org/package/2006/relationships";
  const header = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const contentType = "application/vnd.openxmlformats-officedocument.spreadsheetml";

  zip.file(
    "[Content_Types].xml",
    `${header}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${contentType}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${contentType}.styles+xml"/>${sheets
      .map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="${contentType}.worksheet+xml"/>`)
      .join("")}</Types>`
  );
  zip.file(
    "_rels/.rels",
    `${header}<Relationships xmlns="${packageRelationships}"><Relationship Id="rId1" Type="${relationships}/officeDocument" Target="xl/workbook.xml"/></Relationships>`
  );
  zip.file(
    "xl/workbook.xml",
    `${header}<workbook xmlns="${main}" xmlns:r="${relationships}"><sheets>${sheets
      .map(({ name }, index) => `<sheet name="${escapeXml(name.replace(/[\\/?*[\]:]/g, " ").slice(0, 31))}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`)
      .join("")}</sheets></workbook>`
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    `${header}<Relationships xmlns="${packageRelationships}">${sheets
      .map((_, index) => `<Relationship Id="rId${index + 1}" Type="${relationships}/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`)
      .join("")}<Relationship Id="rId${sheets.length + 1}" Type="${relationships}/styles" Target="styles.xml"/></Relationships>`
  );
  // Style 1 is the bold header row.
  zip.file(
    "xl/styles.xml",
    `${header}<styleSheet xmlns="${main}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs></styleSheet>`
  );
  sheets.forEach((sheet, index) => zip.file(`xl/worksheets/sheet${index + 1}.xml`, sheetXml(sheet)));
  return zip.generateAsync({ type: "blob", compression: "DEFLATE" });
};
