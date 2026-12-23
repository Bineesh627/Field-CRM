import { MAX_CSV_ROWS } from '@core-field/validation';
import { parse } from 'csv-parse/sync';
import { invalid } from '../../kernel/errors.js';

export type ImportKind = 'leads' | 'customers';

export const COLUMNS: Record<ImportKind, readonly string[]> = {
  customers: ['name', 'phone', 'email', 'address'],
  leads: ['name', 'phone', 'email', 'service', 'notes'],
};

export interface CsvRow {
  /** As a spreadsheet numbers it: the header is row 1. */
  number: number;
  values: Record<string, string>;
  error?: string;
}

const PHONE = /^\+?[0-9 ()-]{6,25}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const LIMITS: Record<string, number> = { name: 200, phone: 25, email: 254, address: 500, service: 200, notes: 4000 };

/** Throws for a file that cannot be read at all. Bad rows are reported one by one. */
export function readCsv(kind: ImportKind, text: string): CsvRow[] {
  if (text.includes('\u0000')) throw invalid('This is not a text file.');
  let records: string[][];
  try {
    records = parse(text, { bom: true, skip_empty_lines: true, trim: true, relax_column_count: true });
  } catch {
    throw invalid('The file is not valid CSV. Check for an unclosed quote.');
  }
  const [header, ...rows] = records;
  if (!header) throw invalid('The file is empty.');
  const columns = header.map((c) => c.toLowerCase());
  const unknown = columns.filter((c) => !COLUMNS[kind].includes(c));
  if (unknown.length || new Set(columns).size !== columns.length || !columns.includes('name')) {
    throw invalid(`The first row must name the columns: ${COLUMNS[kind].join(', ')}. "name" is required.`);
  }
  if (!rows.length) throw invalid('The file has no rows.');
  if (rows.length > MAX_CSV_ROWS) throw invalid(`A file can hold at most ${MAX_CSV_ROWS} rows.`);

  return rows.map((cells, index) => {
    const values = Object.fromEntries(columns.map((c, i) => [c, cells[i] ?? '']));
    const error = cells.length !== columns.length ? 'wrong number of columns' : rowError(values);
    return { number: index + 2, values, ...(error ? { error } : {}) };
  });
}

function rowError(values: Record<string, string>): string | null {
  if (!values['name']) return 'name is missing';
  for (const [column, value] of Object.entries(values)) {
    if (value.length > LIMITS[column]!) return `${column} is too long`;
  }
  if (values['phone'] && !PHONE.test(values['phone'])) return 'phone is not a phone number';
  if (values['email'] && !EMAIL.test(values['email'])) return 'email is not an email address';
  return null;
}
