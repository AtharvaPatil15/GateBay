export interface CsvLine {
  line: number;
  cells: string[];
}

/**
 * A small RFC 4180 reader: quoted fields, doubled quotes, commas and newlines inside quotes, CRLF or LF,
 * a leading byte order mark. Returns each row with the line it starts on, counted as an editor shows it: blank lines
 * are skipped and a quoted field may span lines, so the row number says little. Limits are the caller's job (see maxRows).
 */
export function parseCsv(text: string, opts: { maxRows?: number } = {}): CsvLine[] {
  const maxRows = opts.maxRows ?? Infinity;
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: CsvLine[] = [];
  let line = 1;
  let start = 1;
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const endField = () => {
    row.push(field);
    field = '';
  };
  const endRow = () => {
    endField();
    if (!(row.length === 1 && row[0] === '')) rows.push({ line: start, cells: row }); // skip blank lines
    row = [];
    start = line;
    if (rows.length > maxRows) throw new RangeError('too_many_rows');
  };
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (ch === '\n' || (ch === '\r' && src[i + 1] !== '\n')) line++;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"' && field === '') quoted = true;
    else if (ch === ',') endField();
    else if (ch === '\n') endRow();
    else if (ch === '\r') {
      if (src[i + 1] === '\n') {
        i++;
        line++;
      }
      endRow();
    } else field += ch;
  }
  if (quoted) throw new SyntaxError('unterminated_quote');
  if (field !== '' || row.length > 0) endRow();
  return rows;
}

/**
 * One cell of CSV output. A cell that starts with =, +, - or @ (or a tab or carriage return) would run as a
 * formula when the file is opened in a spreadsheet, so it gets a leading apostrophe. Quotes are doubled and the
 * cell is quoted when it holds a comma, quote or line break.
 */
export function csvCell(value: string | number | boolean | Date | null | undefined): string {
  let s = value instanceof Date ? value.toISOString() : value == null ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const csvRow = (cells: (string | number | boolean | Date | null | undefined)[]): string =>
  cells.map(csvCell).join(',');
