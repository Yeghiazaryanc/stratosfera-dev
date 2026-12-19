import { z } from 'zod';
import {
  type KbLineStatus,
  type KbSanitizeCounts,
  countLine,
  emptyCounts,
  hiddenTotal,
  sanitizeKnowledgeLine,
} from './kb-sanitizer';

/**
 * Structured, editable knowledge document (template-seeded or owner-edited).
 * One language per document. Promo lines are seeded disabled and only reach
 * the AI after the owner enables them. Rendering + sanitizing is pure, so the
 * indexer, the Live Preview and the tests all see exactly the same text.
 */

export const KB_DOCUMENT_VERSION = 1;
export const KB_DOCUMENT_MAX_SECTIONS = 40;
export const KB_DOCUMENT_MAX_LINES = 400;
export const KB_DOCUMENT_MAX_CHARS = 50_000;

const KbIdSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, { error: 'Invalid id' });

export const KbLineKindSchema = z.enum(['fact', 'promo']);
export type KbLineKind = z.infer<typeof KbLineKindSchema>;

export const KbLineSchema = z.object({
  id: KbIdSchema,
  text: z.string().max(1000, { error: 'Maximum 1000 characters per line' }),
  kind: KbLineKindSchema,
  enabled: z.boolean(),
});
export type KbLine = z.infer<typeof KbLineSchema>;

export const KbSectionSchema = z.object({
  id: KbIdSchema,
  heading: z.string().max(200),
  lines: z.array(KbLineSchema).max(100),
});
export type KbSection = z.infer<typeof KbSectionSchema>;

export const KbDocumentSchema = z
  .object({
    version: z.literal(KB_DOCUMENT_VERSION),
    sections: z.array(KbSectionSchema).max(KB_DOCUMENT_MAX_SECTIONS),
  })
  .superRefine((doc, ctx) => {
    const ids = new Set<string>();
    let lines = 0;
    let chars = 0;
    for (const section of doc.sections) {
      if (ids.has(section.id)) {
        ctx.addIssue({ code: 'custom', message: `Duplicate id ${section.id}`, path: ['sections'] });
      }
      ids.add(section.id);
      chars += section.heading.length;
      for (const line of section.lines) {
        if (ids.has(line.id)) {
          ctx.addIssue({ code: 'custom', message: `Duplicate id ${line.id}`, path: ['sections'] });
        }
        ids.add(line.id);
        lines += 1;
        chars += line.text.length;
      }
    }
    if (lines > KB_DOCUMENT_MAX_LINES) {
      ctx.addIssue({ code: 'custom', message: `Maximum ${String(KB_DOCUMENT_MAX_LINES)} lines` });
    }
    if (chars > KB_DOCUMENT_MAX_CHARS) {
      ctx.addIssue({
        code: 'custom',
        message: `Maximum ${String(KB_DOCUMENT_MAX_CHARS)} characters`,
      });
    }
  });
export type KbDocument = z.infer<typeof KbDocumentSchema>;

export interface SanitizedDocLine {
  id: string;
  kind: KbLineKind;
  enabled: boolean;
  original: string;
  output: string | null;
  status: KbLineStatus;
}

export interface SanitizedDocSection {
  id: string;
  heading: string | null;
  lines: SanitizedDocLine[];
}

export interface SanitizedDocument {
  /** Exactly what is chunked + embedded for RAG (empty → no chunks). */
  text: string;
  sections: SanitizedDocSection[];
  counts: KbSanitizeCounts;
  hiddenCount: number;
}

/** Document → sanitized AI-facing text + per-line statuses (pure). */
export function sanitizeKnowledgeDocument(doc: KbDocument): SanitizedDocument {
  const counts = emptyCounts();
  const sections: SanitizedDocSection[] = [];
  const blocks: string[] = [];
  for (const section of doc.sections) {
    const lines = section.lines.map((line): SanitizedDocLine => {
      const { output, status } = sanitizeKnowledgeLine(line.text, line.enabled);
      countLine(counts, status);
      return {
        id: line.id,
        kind: line.kind,
        enabled: line.enabled,
        original: line.text,
        output,
        status,
      };
    });
    const visible = lines.flatMap((l) => (l.output === null ? [] : [l.output]));
    // A heading with a placeholder, or with no visible lines left, is dropped.
    const heading = sanitizeKnowledgeLine(section.heading);
    const headingText = heading.status === 'visible' ? heading.output : null;
    sections.push({ id: section.id, heading: visible.length > 0 ? headingText : null, lines });
    if (visible.length > 0) {
      blocks.push([...(headingText === null ? [] : [headingText]), ...visible].join('\n'));
    }
  }
  return { text: blocks.join('\n\n'), sections, counts, hiddenCount: hiddenTotal(counts) };
}

/** Toggle one promo line (pure; unknown / non-promo ids → null). */
export function setKbLineEnabled(
  doc: KbDocument,
  lineId: string,
  enabled: boolean,
): KbDocument | null {
  const isTarget = (line: KbLine) => line.id === lineId && line.kind === 'promo';
  if (!doc.sections.some((section) => section.lines.some(isTarget))) return null;
  return {
    ...doc,
    sections: doc.sections.map((section) => ({
      ...section,
      lines: section.lines.map((line) => (isTarget(line) ? { ...line, enabled } : line)),
    })),
  };
}
