/** Stands in for an API process that dies while its parser child is stuck. Run through tsx. */
import { createFileParser } from '../../lib/file-parsing/parser-process';
import { createLogger } from '../../lib/logger';

const parser = createFileParser({ logger: createLogger({ level: 'silent' }) });
await parser.parse(
  { task: 'knowledge', kind: 'text', bytes: Buffer.from('['.repeat(1_000_000)) },
  { deadlineMs: 60_000, correlationId: 'orphan-test' },
);
