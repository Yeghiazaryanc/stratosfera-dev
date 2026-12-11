import { URL_IMPORT_MAX_TEXT_CHARS } from '@stratosfera/shared';
import { load } from 'cheerio';
import { normalizeExtractedText } from './extractors';

export interface ExtractedPage {
  title: string | null;
  description: string | null;
  /** Normalised main text (title + description + body), capped. */
  text: string;
}

/** Chrome, scripts and embedded media never carry business facts. */
const STRIPPED =
  'script, style, noscript, svg, nav, footer, header, iframe, template, form, canvas';
const BLOCKS =
  'p, div, section, article, main, aside, li, dt, dd, tr, table, ul, ol, dl, blockquote, pre, address, figure, figcaption, h1, h2, h3, h4, h5, h6';
/** Prefer a semantic main region when it carries real content. */
const MAIN_MIN_CHARS = 200;

function clean(value: string | undefined): string | null {
  if (value === undefined) return null;
  const text = normalizeExtractedText(value).replace(/\s+/gu, ' ').trim();
  return text === '' ? null : text;
}

function capChars(text: string, max: number): string {
  if (text.length <= max) return text;
  // Do not split a surrogate pair at the boundary.
  const cut = text.slice(0, max);
  return /[\uD800-\uDBFF]$/u.test(cut) ? cut.slice(0, -1) : cut;
}

/** Pure HTML → clean text (no network). Plain-text pages pass through normalisation. */
export function extractPageText(
  body: string,
  contentType: string,
  maxChars: number = URL_IMPORT_MAX_TEXT_CHARS,
): ExtractedPage {
  if (contentType === 'text/plain') {
    return {
      title: null,
      description: null,
      text: capChars(normalizeExtractedText(body), maxChars),
    };
  }

  const $ = load(body);
  const title = clean($('title').first().text());
  const description = clean(
    $('meta[name="description"]').attr('content') ??
      $('meta[property="og:description"]').attr('content'),
  );

  $(STRIPPED).remove();
  $('br').replaceWith('\n');
  $(BLOCKS).each((_, el) => {
    $(el).prepend('\n').append('\n');
  });
  $('td, th').each((_, el) => {
    $(el).append(' | ');
  });

  const main = $('main, article, [role="main"]').first();
  const mainText = main.length > 0 ? normalizeExtractedText(main.text()) : '';
  const bodyText =
    mainText.length >= MAIN_MIN_CHARS ? mainText : normalizeExtractedText($('body').text());

  const parts = [
    title === null ? null : `# ${title}`,
    description,
    bodyText.replace(/[ ]*\|[ ]*\n/gu, '\n'),
  ].filter((p): p is string => p !== null && p !== '');
  const text = capChars(normalizeExtractedText(parts.join('\n\n')), maxChars);
  return { title, description, text };
}
