const MB = 1024 * 1024;

/** Memory ceiling of one parser child process. */
export const PARSER_HEAP_MB = 192;
export const PARSER_SEMI_SPACE_MB = 8;
/** Whole process, incl. buffers outside the JS heap (inflated PDF / ZIP data). */
export const PARSER_MAX_RSS_BYTES = 320 * MB;

export const PARSE_DEADLINE_MS = {
  servicesImport: 5_000,
  html: 5_000,
  pdf: 20_000,
  document: 10_000,
} as const;

/** API only: requests allowed to wait for the single parser slot, and for how long. */
export const API_MAX_WAITING_PARSES = 4;
export const API_MAX_PARSE_WAIT_MS = 10_000;

/** ~6x what can be indexed (200 chunks); text beyond it is never used. */
export const MAX_EXTRACTED_CHARS = 2_000_000;
export const MAX_PDF_PAGES = 2_000;

export const ZIP_MAX_ENTRIES = 2_000;
/** Every entry counts, images included. */
export const ZIP_MAX_TOTAL_BYTES = 50 * MB;
export const ZIP_MAX_XML_PART_BYTES = { xlsx: 20 * MB, docx: 8 * MB } as const;
export const ZIP_MAX_RATIO = 200;
/** Small parts may legitimately compress very well. */
export const ZIP_RATIO_MIN_BYTES = MB;

export const XLSX_MAX_ROW = 100_000;
/** Column XFD, the last one Excel supports. */
export const XLSX_MAX_COLUMN = 16_384;
