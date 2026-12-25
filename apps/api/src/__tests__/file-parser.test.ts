import { execFile, spawn } from 'node:child_process';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import {
  AppError,
  type KnowledgeFileKind,
  hiddenTotal,
  sanitizeKnowledgeText,
} from '@stratosfera/shared';
import { afterEach, describe, expect, it } from 'vitest';
import {
  type FileParser,
  type FileParserOptions,
  createFileParser,
} from '../lib/file-parsing/parser-process';
import { extractDocumentText } from '../modules/knowledge/extractors';
import { extractPageText } from '../modules/knowledge/html-extractor';
import { parseServiceRows, parseServicesFile } from '../modules/services/services-import';
import { buildDocx, docxEntries, wordXml } from './helpers/docx-fixture';
import { buildPaddedPdf, buildPdf } from './helpers/pdf-fixture';
import { createCapturingLogger } from './helpers/test-app';
import { buildXlsx, sheetXml, xlsxEntries } from './helpers/xlsx-fixture';
import { buildZip } from './helpers/zip-fixture';

/** Real child processes: nothing here is mocked. */

const run = promisify(execFile);
const parsers: FileParser[] = [];

function start(options: Partial<FileParserOptions> = {}) {
  const { logger, output } = createCapturingLogger();
  const parser = createFileParser({ logger, ...options });
  parsers.push(parser);
  return { parser, output };
}

afterEach(() => {
  for (const parser of parsers.splice(0)) parser.shutdown();
});

const child = (name: string) => new URL(`./helpers/parser-children/${name}`, import.meta.url);

const knowledge = (
  parser: FileParser,
  bytes: Buffer,
  kind: KnowledgeFileKind,
  deadlineMs = 10_000,
) => parser.parse({ task: 'knowledge', kind, bytes }, { deadlineMs, correlationId: 'corr-1' });

/** Sanitizer input that takes minutes: blocks the child's main thread for good. */
const STUCK = Buffer.from('['.repeat(1_000_000));

async function childPids(parent: number = process.pid): Promise<number[]> {
  const { stdout } = await run('ps', ['-A', '-o', 'pid=,ppid=,command=']);
  return stdout
    .split('\n')
    .map((line) => line.trim().split(/\s+/u))
    .filter(
      ([, ppid, ...command]) =>
        ppid === String(parent) && command.join(' ').includes('parser-child'),
    )
    .map(([pid]) => Number(pid));
}

async function waitForChild(parent?: number): Promise<number> {
  for (;;) {
    const [pid] = await childPids(parent);
    if (pid !== undefined) return pid;
    await sleep(20);
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    // ESRCH: no such process.
    return false;
  }
}

describe('genuine files', () => {
  it('returns the same text and hidden-line count as before, for every kind and language', async () => {
    const { parser } = start();
    const lines = [
      'Haircut 12 000 AMD',
      'Սանրվածք՝ 12 000 դրամ։',
      'Стрижка: 12 000',
      'Price: $[Price]',
    ];
    const files: [KnowledgeFileKind, Buffer][] = [
      ['pdf', buildPdf(['Free parking behind the studio.', 'Price: $[Price]'])],
      ['docx', buildDocx(lines)],
      ['text', Buffer.from(lines.join('\n'))],
      ['csv', Buffer.from(`service,price\n${lines[1] ?? ''},1\nСтрижка,[Price]\n`)],
      [
        'xlsx',
        buildXlsx([
          ['Ծառայություն', 'Цена'],
          ['Սանրվածք', 12000],
          ['Стрижка', '[Price]'],
        ]),
      ],
    ];
    for (const [kind, bytes] of files) {
      const { text, counts } = sanitizeKnowledgeText(await extractDocumentText(bytes, kind));
      expect(counts.hiddenPlaceholder, kind).toBe(1);
      expect(await knowledge(parser, bytes, kind)).toEqual({
        task: 'knowledge',
        text,
        hiddenLines: hiddenTotal(counts),
      });
    }
  });

  it('extracts web pages', async () => {
    const { parser } = start();
    const body = '<title>Գներ</title><main><p>Balayage — 25 000 AMD</p></main>';
    const result = await parser.parse(
      { task: 'html', contentType: 'text/html', body },
      { deadlineMs: 5_000, correlationId: 'corr-1' },
    );
    expect(result).toEqual({ task: 'html', ...extractPageText(body, 'text/html') });

    const long = `<title>${'t'.repeat(5_000)}</title><meta name="description" content="${'d'.repeat(5_000)}">`;
    const capped = await parser.parse(
      { task: 'html', contentType: 'text/html', body: long },
      { deadlineMs: 5_000, correlationId: 'corr-1' },
    );
    expect([capped.title?.length, capped.description?.length]).toEqual([1_000, 1_000]);
  });

  it('keeps __proto__, constructor and prototype headers as plain text', async () => {
    const { parser } = start();
    const headers = ['name', 'price', '__proto__', 'constructor', 'prototype'];
    const row = ['Haircut', '100', 'polluted', 'polluted', 'polluted'];
    const csv = Buffer.from(`${headers.join(',')}\n${row.join(',')}\n`);
    for (const file of [csv, buildXlsx([headers, row])]) {
      const table = await parseServicesFile(parser, file, { correlationId: 'corr-1' });
      expect(table).toEqual({ headers, rows: [row] });
      const { rows } = parseServiceRows(table, 'AMD');
      expect(rows).toEqual([
        {
          name: 'Haircut',
          description: null,
          durationMinutes: 60,
          priceMinor: 100,
          currency: 'AMD',
        },
      ]);
      expect(Object.getPrototypeOf(rows[0])).toBe(Object.prototype);
    }
    expect(Reflect.get({}, 'polluted')).toBeUndefined();
    expect(Reflect.get({}, 'name')).toBeUndefined();
  });

  it('stops reading a PDF once there is more text than can be indexed', async () => {
    const { parser } = start();
    const lines = Array.from({ length: 50 }, () => 'The quick brown fox jumps over the lazy dog.');
    // ~2,200 characters a page: the limit is reached near page 900 of 1,900.
    const pdf = await buildPaddedPdf({ lines, paddingMb: 0, pages: 1_900 });
    const { text } = await knowledge(parser, pdf, 'pdf', 20_000);
    expect(text.length).toBeGreaterThan(1_900_000);
    expect(text.length).toBeLessThanOrEqual(2_000_000);
  });
});

describe('hostile files', () => {
  it('rejects crafted Office files with a code only, never their content', async () => {
    const { parser, output } = start();
    const secret = 'SENTINEL-37499123456';
    const cases: [KnowledgeFileKind, Buffer, string][] = [
      ['xlsx', buildZip(xlsxEntries(sheetXml('<row r="900000000"/>'))), 'TOO_COMPLEX'],
      ['xlsx', buildZip(xlsxEntries(`<!DOCTYPE a [<!ENTITY b "${secret}">]><a/>`)), 'INVALID_FILE'],
      ['docx', buildZip(docxEntries(`<w:${secret}>`)), 'INVALID_FILE'],
      ['docx', buildZip([{ name: `${secret}.txt`, data: secret }]), 'TYPE_MISMATCH'],
      ['docx', buildZip(docxEntries(wordXml('<w:p>'.repeat(50_000)))), 'INVALID_FILE'],
      ['pdf', Buffer.from(`%PDF-1.4\n${secret}`), 'INVALID_FILE'],
      ['pdf', Buffer.concat([buildPdf([]), buildXlsx([[secret], ['b']])]), 'EMPTY'],
    ];
    for (const [kind, bytes, code] of cases) {
      const error = await knowledge(parser, bytes, kind).catch((err: unknown) => err);
      expect(error, kind).toMatchObject({ name: 'FileParseError', code, transient: false });
      expect(String(error)).not.toContain('SENTINEL');
    }
    expect(output().split('file parsing failed')).toHaveLength(cases.length + 1);
    expect(output()).toContain('"correlationId":"corr-1"');
    expect(output()).not.toContain('SENTINEL');
  });

  it('kills a workbook that only explodes inside the parser', async () => {
    const { parser } = start();
    // Every address is allowed, but 20,000 rows x 16,384 columns are not affordable.
    const rows = Array.from({ length: 20_000 }, (_, i) => `<row r="${String(i + 1)}"/>`).join('');
    const bytes = buildZip(
      xlsxEntries(sheetXml(`${rows}<row r="20001"><c r="XFD20001"><v>1</v></c></row>`)),
    );
    await expect(knowledge(parser, bytes, 'xlsx')).rejects.toMatchObject({ code: 'MEMORY' });
  });

  it('kills a 1 MB PDF that inflates to 1 GB outside the JS heap, and recovers', async () => {
    const { parser } = start();
    const bomb = await buildPaddedPdf({ lines: ['hi'], paddingMb: 1_024, pages: 1 });
    expect(bomb.length).toBeLessThan(2 * 1024 * 1024);
    await expect(knowledge(parser, bomb, 'pdf', 20_000)).rejects.toMatchObject({ code: 'MEMORY' });
    expect(await childPids()).toEqual([]);
    expect((await knowledge(parser, Buffer.from('still alive'), 'text')).text).toBe('still alive');
  }, 60_000);

  it('kills slow PDFs, sanitizer input and pages at the deadline', async () => {
    const { parser } = start();
    const pdf = await buildPaddedPdf({ lines: ['hi'], paddingMb: 1, pages: 2_000 });
    const page = '<div>'.repeat(400_000);
    const options = { deadlineMs: 1_500, correlationId: 'corr-1' };
    const started = performance.now();
    await expect(knowledge(parser, pdf, 'pdf', 1_500)).rejects.toMatchObject({ code: 'TIMEOUT' });
    await expect(knowledge(parser, STUCK, 'text', 1_500)).rejects.toMatchObject({
      code: 'TIMEOUT',
    });
    await expect(
      parser.parse({ task: 'html', contentType: 'text/html', body: page }, options),
    ).rejects.toMatchObject({ transient: false });
    expect(performance.now() - started).toBeLessThan(8_000);
    expect(await childPids()).toEqual([]);
  }, 30_000);

  it('never blocks the event loop of the caller', async () => {
    const { parser } = start();
    let last = performance.now();
    let longest = 0;
    const probe = setInterval(() => {
      const now = performance.now();
      longest = Math.max(longest, now - last);
      last = now;
    }, 10);
    await expect(knowledge(parser, STUCK, 'text', 1_500)).rejects.toMatchObject({
      code: 'TIMEOUT',
    });
    clearInterval(probe);
    expect(longest).toBeLessThan(500);
  });
});

describe('process handling', () => {
  it('starts the child without secrets or inherited flags', async () => {
    const { parser } = start({ childUrl: child('echo-child.mjs') });
    const inherited = process.execArgv;
    process.execArgv = [...inherited, '--inspect=0'];
    try {
      const echo = await parser.parse(
        { task: 'html', contentType: 'text/html', body: '' },
        { deadlineMs: 4_000, correlationId: 'corr-1' },
      );
      expect(JSON.parse(echo.title ?? '')).toEqual([
        '--max-old-space-size=192',
        '--max-semi-space-size=8',
      ]);
      // macOS adds __CF_USER_TEXT_ENCODING by itself; Node adds its IPC variables.
      expect(echo.description).not.toMatch(/DATABASE|REDIS|SECRET|PATH/u);
      expect(JSON.parse(echo.text)).toEqual([
        String(320 * 1024 * 1024),
        '5000',
        String(process.pid),
      ]);
    } finally {
      process.execArgv = inherited;
    }
  });

  it('reports crashes, answers outside the protocol and outside kills as permanent', async () => {
    const broken = [
      start({ childUrl: child('crash-child.mjs') }),
      start({ childUrl: child('garbage-child.mjs') }),
    ];
    for (const { parser } of broken) {
      await expect(knowledge(parser, Buffer.from('a'), 'text')).rejects.toMatchObject({
        code: 'CRASH',
        transient: false,
      });
    }
    const { parser } = start();
    const parse = knowledge(parser, STUCK, 'text');
    const pid = await waitForChild();
    // Past its start, so the file is to blame.
    await sleep(1_000);
    process.kill(pid, 'SIGKILL');
    await expect(parse).rejects.toMatchObject({ code: 'MEMORY', transient: false });
  });

  it('does not blame the file when the child never got to it or was told to stop', async () => {
    for (const name of ['missing-child.mjs', 'hang-child.mjs']) {
      const { parser: broken } = start({ childUrl: child(name) });
      await expect(knowledge(broken, Buffer.from('a'), 'text', 1_000), name).rejects.toMatchObject({
        code: 'START_FAILED',
        transient: true,
      });
    }
    const { parser } = start();
    const parse = knowledge(parser, STUCK, 'text');
    const pid = await waitForChild();
    await sleep(1_000);
    process.kill(pid, 'SIGTERM');
    await expect(parse).rejects.toMatchObject({ code: 'SHUTDOWN', transient: true });
  });

  it('reports a child that cannot start as transient, and frees the slot', async () => {
    const { parser } = start();
    const { execPath } = process;
    process.execPath = '/nonexistent/node';
    try {
      await expect(knowledge(parser, Buffer.from('a'), 'text')).rejects.toMatchObject({
        code: 'START_FAILED',
        transient: true,
      });
    } finally {
      process.execPath = execPath;
    }
    expect((await knowledge(parser, Buffer.from('a'), 'text')).text).toBe('a');
  });

  it('dies with its parent, even while stuck in synchronous code', async () => {
    const script = path.join(import.meta.dirname, 'helpers/parser-parent.ts');
    const parent = spawn(process.execPath, ['--import', 'tsx', script], { stdio: 'ignore' });
    const { pid } = parent;
    if (pid === undefined) throw new Error('parent did not start');
    const orphan = await waitForChild(pid);
    // Long enough for the child to be deep inside the sanitizer.
    await sleep(1_000);
    expect(isAlive(orphan)).toBe(true);
    parent.kill('SIGKILL');
    const deadline = performance.now() + 2_000;
    while (isAlive(orphan) && performance.now() < deadline) await sleep(20);
    expect(isAlive(orphan)).toBe(false);
  });
});

describe('queueing', () => {
  const small = Buffer.from('small');

  it('runs one child at a time and answers BUSY beyond the queue limit', async () => {
    const { parser } = start({ maxWaiting: 1 });
    const first = knowledge(parser, STUCK, 'text', 2_000);
    const second = knowledge(parser, small, 'text');
    await expect(knowledge(parser, small, 'text')).rejects.toMatchObject({
      code: 'BUSY',
      transient: true,
    });
    await waitForChild();
    expect(await childPids()).toHaveLength(1);
    await expect(first).rejects.toMatchObject({ code: 'TIMEOUT' });
    expect((await second).text).toBe('small');
  });

  it('gives up waiting after the limit', async () => {
    const { parser } = start({ maxWaitMs: 200 });
    const first = knowledge(parser, STUCK, 'text', 2_000);
    const started = performance.now();
    await expect(knowledge(parser, small, 'text')).rejects.toMatchObject({ code: 'BUSY' });
    expect(performance.now() - started).toBeLessThan(800);
    await expect(first).rejects.toMatchObject({ code: 'TIMEOUT' });
  });

  it('never starts a child for a waiter that left', async () => {
    const { parser, output } = start({ maxWaiting: 1 });
    const first = knowledge(parser, STUCK, 'text', 2_000);
    const gone = new AbortController();
    const second = parser.parse(
      { task: 'knowledge', kind: 'text', bytes: small },
      { deadlineMs: 5_000, correlationId: 'gone', signal: gone.signal },
    );
    gone.abort();
    await expect(second).rejects.toMatchObject({ code: 'ABORTED' });
    // Its place in the queue is free again.
    const third = knowledge(parser, small, 'text');
    await expect(first).rejects.toMatchObject({ code: 'TIMEOUT' });
    expect((await third).text).toBe('small');
    expect(output()).not.toContain('"correlationId":"gone"');
  });

  it('kills the running child when its request is aborted', async () => {
    const { parser } = start();
    const gone = new AbortController();
    const parse = parser.parse(
      { task: 'knowledge', kind: 'text', bytes: STUCK },
      { deadlineMs: 30_000, correlationId: 'gone', signal: gone.signal },
    );
    const pid = await waitForChild();
    gone.abort();
    await expect(parse).rejects.toMatchObject({ code: 'ABORTED' });
    expect(isAlive(pid)).toBe(false);
    await expect(
      parser.parse(
        { task: 'knowledge', kind: 'text', bytes: small },
        { deadlineMs: 5_000, correlationId: 'gone', signal: gone.signal },
      ),
    ).rejects.toMatchObject({ code: 'ABORTED' });
  });

  it('shuts down at once: child killed, waiters and later calls rejected', async () => {
    const { parser } = start();
    const active = knowledge(parser, STUCK, 'text', 30_000);
    const waiting = knowledge(parser, small, 'text');
    const pid = await waitForChild();
    const started = performance.now();
    parser.shutdown();
    const rejected = { status: 'rejected', reason: { code: 'SHUTDOWN', transient: true } };
    expect(
      await Promise.allSettled([active, waiting, knowledge(parser, small, 'text')]),
    ).toMatchObject([rejected, rejected, rejected]);
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(isAlive(pid)).toBe(false);
  });
});

describe('services import errors', () => {
  async function importError(parser: FileParser, bytes: Buffer): Promise<AppError> {
    const error = await parseServicesFile(parser, bytes, { correlationId: 'corr-1' }).catch(
      (err: unknown) => err,
    );
    if (!(error instanceof AppError)) throw new Error('expected an AppError');
    return error;
  }

  it('maps every outcome to a client-safe envelope', async () => {
    const { parser } = start();
    const cases: [Buffer, string][] = [
      [buildZip(xlsxEntries(sheetXml('<row r="900000000"/>'))), 'too large or complex'],
      [Buffer.from('name,price\n'), 'no data rows'],
      [
        Buffer.from(['name,price', ...Array.from({ length: 201 }, () => 'a,1')].join('\n')),
        'more than 200 rows',
      ],
      [Buffer.from('name\n"broken'), 'could not be read'],
      [Buffer.from([0xff, 0xfe, 0x00]), 'Upload a .csv'],
      // 200 rows x 50 columns x 2,000 characters
      [
        Buffer.from(
          Array.from({ length: 100 }, () => Array(20).fill('x'.repeat(1_020)).join(',')).join('\n'),
        ),
        'too large or complex',
      ],
    ];
    for (const [bytes, message] of cases) {
      const error = await importError(parser, bytes);
      expect(error).toMatchObject({ code: 'VALIDATION_ERROR', status: 400 });
      expect(error.fieldErrors?.file?.[0]).toContain(message);
    }
    parser.shutdown();
    const busy = await importError(parser, Buffer.from('name,price\na,1\n'));
    expect(busy).toMatchObject({ code: 'SERVICE_UNAVAILABLE', status: 503 });
  });
});
