import { Prisma as PrismaNs, type Prisma } from '@stratosfera/db';
import {
  AppError,
  type FieldErrors,
  SERVICES_IMPORT_MAX_ROWS,
  type ServiceImportMode,
  type ServiceImportResult,
  type ServiceImportRow,
  ServiceImportRowSchema,
  type SupportedCurrency,
  SupportedCurrencySchema,
  parseMajorToMinor,
  serviceImportErrorKey,
} from '@stratosfera/shared';
import { PARSE_DEADLINE_MS } from '../../lib/file-parsing/limits';
import type { FileParseErrorCode, FileParser } from '../../lib/file-parsing/parser-process';
import {
  SPREADSHEET_ERROR_MESSAGES,
  type SheetTable,
  neutralizeFormula,
} from '../../lib/spreadsheet-parser';
import type { AuthContext } from '../auth/auth-context';
import { validateFileSignature } from '../knowledge/file-validator';
import { writeAudit } from '../shared/audit';
import { toParseAppError } from '../shared/file-parse-errors';
import { serviceNameKey } from '../templates/templates.service';

type Tx = Prisma.TransactionClient;
type Field = 'name' | 'price' | 'duration' | 'currency' | 'description';

/** Accepted header spellings (EN / HY / RU), compared after normalisation. */
const HEADER_ALIASES: Readonly<Record<Field, readonly string[]>> = {
  name: [
    'name',
    'service',
    'service name',
    'title',
    'item',
    'ծառայություն',
    'անվանում',
    'услуга',
    'название',
    'наименование',
  ],
  price: ['price', 'cost', 'amount', 'price amd', 'գին', 'արժեք', 'цена', 'стоимость'],
  duration: [
    'duration',
    'duration minutes',
    'duration min',
    'minutes',
    'mins',
    'տևողություն',
    'րոպե',
    'длительность',
    'минуты',
    'продолжительность',
  ],
  currency: ['currency', 'արժույթ', 'валюта'],
  description: ['description', 'details', 'notes', 'նկարագրություն', 'описание'],
};

/** Default when the sheet has no duration column (price lists often omit it). */
export const IMPORT_DEFAULT_DURATION_MINUTES = 60;
const MAX_REPORTED_ERRORS = 50;

function normalizeHeader(header: string): string {
  return header
    .normalize('NFC')
    .toLocaleLowerCase()
    .replace(/\(.*?\)/gu, ' ')
    .replace(/[_\-./:]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}

/** Maps each known field to its column index (first match wins). */
export function detectColumns(headers: readonly string[]): Partial<Record<Field, number>> {
  const columns: Partial<Record<Field, number>> = {};
  headers.forEach((raw, index) => {
    const header = normalizeHeader(raw);
    for (const field of Object.keys(HEADER_ALIASES) as Field[]) {
      if (columns[field] === undefined && HEADER_ALIASES[field].includes(header)) {
        columns[field] = index;
        return;
      }
    }
  });
  return columns;
}

/** Strips currency symbols / codes and spaces: "15 000 ֏" → "15000", "$12.50" → "12.50". */
function cleanAmount(raw: string): string {
  return raw.replace(/[^\d.,]/gu, '');
}

export interface ParsedServiceRows {
  rows: ServiceImportRow[];
}

/**
 * Pure: validates every row with Zod and collects row-level errors keyed
 * `rows.<n>.<field>` (n = 1-based data row). Any error rejects the whole file.
 */
export function parseServiceRows(
  table: SheetTable,
  defaultCurrency: SupportedCurrency,
): ParsedServiceRows {
  const columns = detectColumns(table.headers);
  const missingColumns: string[] = [];
  if (columns.name === undefined) missingColumns.push('Add a "name" (or "service") column');
  if (columns.price === undefined) missingColumns.push('Add a "price" column');
  if (missingColumns.length > 0) {
    throw new AppError('VALIDATION_ERROR', 'Required columns are missing', {
      fieldErrors: { file: missingColumns },
    });
  }

  const cell = (row: readonly string[], field: Field): string => {
    const index = columns[field];
    return index === undefined ? '' : (row[index] ?? '');
  };

  const errors: FieldErrors = {};
  let errorRows = 0;
  const addError = (rowNumber: number, field: string, message: string) => {
    if (Object.keys(errors).length >= MAX_REPORTED_ERRORS) return;
    (errors[serviceImportErrorKey(rowNumber, field)] ??= []).push(message);
  };

  const rows: ServiceImportRow[] = [];
  const seen = new Map<string, number>();
  table.rows.forEach((row, index) => {
    const rowNumber = index + 1;
    let rowHasError = false;

    const currencyRaw = cell(row, 'currency').toUpperCase();
    const currency = currencyRaw === '' ? defaultCurrency : currencyRaw;
    const parsedCurrency = SupportedCurrencySchema.safeParse(currency);

    const priceRaw = cell(row, 'price');
    const priceMinor = parsedCurrency.success
      ? parseMajorToMinor(cleanAmount(priceRaw), parsedCurrency.data)
      : null;
    if (priceRaw.startsWith('-')) {
      addError(rowNumber, 'price', 'Price cannot be negative');
      rowHasError = true;
    } else if (parsedCurrency.success && priceMinor === null) {
      addError(rowNumber, 'price', 'Enter a valid price');
      rowHasError = true;
    }

    const durationRaw = cell(row, 'duration');
    const duration = durationRaw === '' ? IMPORT_DEFAULT_DURATION_MINUTES : Number(durationRaw);
    const description = cell(row, 'description');
    const name = cell(row, 'name');

    const result = ServiceImportRowSchema.safeParse({
      // Stored text is formula-neutralised (CSV-injection guard on later exports).
      name: neutralizeFormula(name),
      description: description === '' ? null : neutralizeFormula(description),
      durationMinutes: duration,
      priceMinor: priceMinor ?? 0,
      currency,
    });
    if (!result.success) {
      for (const issue of result.error.issues) {
        const field = String(issue.path[0] ?? 'row');
        // Price errors were already reported from the raw cell above.
        if (field === 'priceMinor' && rowHasError) continue;
        addError(rowNumber, field === 'durationMinutes' ? 'duration' : field, issue.message);
      }
      rowHasError = true;
    }
    if (result.success && !rowHasError) {
      const key = serviceNameKey(result.data.name);
      const previous = seen.get(key);
      if (previous !== undefined) {
        addError(rowNumber, 'name', `Duplicate of row ${String(previous)}`);
        rowHasError = true;
      } else {
        seen.set(key, rowNumber);
        rows.push(result.data);
      }
    }
    if (rowHasError) errorRows += 1;
  });

  if (errorRows > 0) {
    throw new AppError(
      'VALIDATION_ERROR',
      `${String(errorRows)} of ${String(table.rows.length)} rows have errors. Fix them and import again.`,
      { fieldErrors: errors },
    );
  }
  return { rows };
}

const UNSUPPORTED_FILE_MESSAGE = 'Upload a .csv (UTF-8) or .xlsx file';

function parseErrorMessage(code: FileParseErrorCode): string {
  switch (code) {
    case 'TOO_MANY_ROWS':
      return `The file has more than ${String(SERVICES_IMPORT_MAX_ROWS)} rows`;
    case 'INVALID_FILE':
    case 'EMPTY':
      return SPREADSHEET_ERROR_MESSAGES[code];
    case 'TYPE_MISMATCH':
      return UNSUPPORTED_FILE_MESSAGE;
    default:
      return SPREADSHEET_ERROR_MESSAGES.TOO_COMPLEX;
  }
}

/** Content-sniffed, isolated parse: ZIP workbook → xlsx, valid UTF-8 → csv. */
export async function parseServicesFile(
  fileParser: FileParser,
  bytes: Buffer,
  options: { correlationId: string; signal?: AbortSignal },
): Promise<SheetTable> {
  const kind = (['xlsx', 'csv'] as const).find((k) => validateFileSignature(bytes, k).ok);
  if (kind === undefined) {
    throw new AppError('VALIDATION_ERROR', UNSUPPORTED_FILE_MESSAGE, {
      fieldErrors: { file: [UNSUPPORTED_FILE_MESSAGE] },
    });
  }
  try {
    const { headers, rows } = await fileParser.parse(
      { task: 'table', kind, maxRows: SERVICES_IMPORT_MAX_ROWS, bytes },
      { deadlineMs: PARSE_DEADLINE_MS.servicesImport, ...options },
    );
    return { headers, rows };
  } catch (err: unknown) {
    throw toParseAppError(err, 'file', parseErrorMessage);
  }
}

/**
 * Atomic catalog write (caller's `withTenantContext` TX). `merge` updates
 * active services by name and creates the rest; `replace` additionally
 * soft-deactivates active services that are not in the file (booking
 * history keeps its FK).
 */
export async function importServices(
  tx: Tx,
  auth: AuthContext,
  rows: readonly ServiceImportRow[],
  mode: ServiceImportMode,
  correlationId: string,
): Promise<ServiceImportResult> {
  await tx.$executeRaw(
    PrismaNs.sql`SELECT pg_advisory_xact_lock(hashtext(${auth.tenantId} || ':services-import'))`,
  );
  const active = await tx.service.findMany({
    where: { isActive: true },
    select: { id: true, name: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  const activeByKey = new Map<string, string>();
  for (const s of active) {
    const key = serviceNameKey(s.name);
    if (!activeByKey.has(key)) activeByKey.set(key, s.id);
  }

  let created = 0;
  let updated = 0;
  const touched = new Set<string>();
  const toCreate: Prisma.ServiceCreateManyInput[] = [];
  for (const row of rows) {
    const existingId = activeByKey.get(serviceNameKey(row.name));
    if (existingId === undefined) {
      toCreate.push({ tenantId: auth.tenantId, ...row, isActive: true });
      created += 1;
      continue;
    }
    await tx.service.update({
      where: { id: existingId },
      data: {
        description: row.description,
        durationMinutes: row.durationMinutes,
        // A spreadsheet row always carries an explicit price.
        priceMinor: row.priceMinor,
        priceStatus: 'SET',
        currency: row.currency,
      },
    });
    touched.add(existingId);
    updated += 1;
  }
  if (toCreate.length > 0) await tx.service.createMany({ data: toCreate });

  let deactivated = 0;
  if (mode === 'replace') {
    const stale = active.filter((s) => !touched.has(s.id)).map((s) => s.id);
    if (stale.length > 0) {
      const res = await tx.service.updateMany({
        where: { id: { in: stale } },
        data: { isActive: false },
      });
      deactivated = res.count;
    }
  }

  const result: ServiceImportResult = {
    mode,
    totalRows: rows.length,
    created,
    updated,
    deactivated,
  };
  await writeAudit(tx, {
    tenantId: auth.tenantId,
    actorUserId: auth.userId,
    action: 'services.imported',
    resourceType: 'service',
    metadata: { ...result },
    correlationId,
  });
  return result;
}
