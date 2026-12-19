import { describe, expect, it } from 'vitest';
import {
  KbDocumentSchema,
  type KbDocument,
  sanitizeKnowledgeDocument,
  setKbLineEnabled,
} from '../kb-document';
import {
  containsPlaceholder,
  isPlaceholderInner,
  normalizeKnowledgeText,
  sanitizeKnowledgeLine,
  sanitizeKnowledgeText,
} from '../kb-sanitizer';

/** Every placeholder family the template copy (EN + HY) may contain. */
const PLACEHOLDER_LINES = [
  'Price: $[Price]',
  'Գինը՝ [Գին] դրամ',
  'Cuisine: [e.g., Armenian and European]',
  'Cuisine: [eg. Armenian]',
  'Խոհանոց՝ [օրինակ՝ հայկական]',
  'Խոհանոց՝ [օր.՝ հայկական]',
  'Address: [Insert full address]',
  'Հասցեն՝ [Նշել հասցեն]',
  'Pets: [Optional: describe your pet policy]',
  'Կենդանիներ՝ [Ոչ պարտադիր՝ նկարագրեք կանոնները]',
  'Device: [Specify device model]',
  'Doctors: [Specialty, years of experience]',
  'Masters: [Role, years of experience]',
  'Բժիշկներ՝ [Մասնագիտացում, աշխատանքային փորձ]',
  'We are in [City/Area].',
  'Գտնվում ենք [Քաղաքի/թաղամասի անուն]։',
  'Welcome to [Clinic Name]!',
  'Welcome to [Salon Name]!',
  'Բարի գալուստ [Կլինիկայի Անվանում]',
  'Rooms: [Count, room types]',
  'Brands: [List car brands]',
  'Ցանկ՝ [Ցանկ]',
  'Կորտեր՝ [Քանակ, ծածկույթի տեսակներ]',
  'Broken: $[Price',
  'Empty: []',
  'Price: ֏[Price]',
] as const;

/** Ordinary brackets that must survive untouched. */
const KEPT_LINES = [
  'See note [1] for details.',
  'Read [our menu](https://example.com/menu) online.',
  'Notes: [Friend / Referral]',
  'Notes: [Friend / Referral: Anna]',
  'Tier [VIP] lounge',
  'A [Pricey] bottle',
] as const;

describe('isPlaceholderInner', () => {
  it.each([
    'Price',
    'e.g., x',
    'Insert x',
    'Optional: x',
    'Specify x',
    'Specialty, x',
    'Role, x',
    'City/Area',
    'Clinic Name',
    'Կլինիկայի Անվանում',
    'Ոչ պարտադիր՝ x',
    'օր.՝ x',
    'Մասնագիտացում, x',
    'Քաղաքի/x',
    '',
  ])('[%s] is a placeholder', (inner) => {
    expect(isPlaceholderInner(inner)).toBe(true);
  });

  it.each(['1', '42', 'Friend / Referral', 'VIP', 'Pricey'])('[%s] is not', (inner) => {
    expect(isPlaceholderInner(inner)).toBe(false);
  });
});

describe('sanitizeKnowledgeLine', () => {
  it.each(PLACEHOLDER_LINES)('hides %s', (line) => {
    expect(containsPlaceholder(line)).toBe(true);
    expect(sanitizeKnowledgeLine(line)).toEqual({ output: null, status: 'hidden_placeholder' });
  });

  it.each(KEPT_LINES)('keeps %s', (line) => {
    expect(containsPlaceholder(line)).toBe(false);
    expect(sanitizeKnowledgeLine(line)).toEqual({ output: line, status: 'visible' });
  });

  it.each([
    ['Free (or $[Price])', 'Free'],
    ['First consultation: Free (or $[Price])', 'First consultation: Free'],
    ['Parking: Free (or $[Price] per night)', 'Parking: Free'],
    ['Կրկնակի այց՝ Անվճար (կամ [Գին] դրամ)', 'Կրկնակի այց՝ Անվճար'],
    ['Կայանատեղի՝ Անվճար (կամ [Գին] դրամ մեկ գիշերվա համար)', 'Կայանատեղի՝ Անվճար'],
    // Inline alternative without parentheses: the clause (and currency unit) goes.
    ['Wi-Fi: Free or $[Price]', 'Wi-Fi: Free'],
    ['Wi-Fi՝ Անվճար կամ [Գին] դրամ', 'Wi-Fi՝ Անվճար'],
  ])('strips the placeholder alternative of a Free line: %s', (line, expected) => {
    expect(sanitizeKnowledgeLine(line)).toEqual({ output: expected, status: 'free_stripped' });
  });

  it('hides a Free line that still holds a placeholder after stripping', () => {
    expect(sanitizeKnowledgeLine('Free (or $[Price]) — VIP $[Price]').status).toBe(
      'hidden_placeholder',
    );
    expect(sanitizeKnowledgeLine('Freedom pass $[Price]').status).toBe('hidden_placeholder');
  });

  it('hides disabled and empty lines', () => {
    expect(sanitizeKnowledgeLine('10% off this month', false)).toEqual({
      output: null,
      status: 'hidden_disabled',
    });
    expect(sanitizeKnowledgeLine('   ')).toEqual({ output: null, status: 'hidden_empty' });
  });

  it('normalizes Unicode and whitespace', () => {
    expect(normalizeKnowledgeText('a\u00A0b\u200B\r\nc')).toBe('a b\nc');
    // Decomposed "é" (e + U+0301) becomes the composed form.
    expect(normalizeKnowledgeText('Cafe\u0301')).toBe('Café');
  });

  it('is idempotent', () => {
    for (const line of [...PLACEHOLDER_LINES, ...KEPT_LINES, 'Free (or $[Price])']) {
      const once = sanitizeKnowledgeLine(line).output;
      if (once !== null) expect(sanitizeKnowledgeLine(once).output).toBe(once);
    }
  });

  it('never leaks a placeholder (combinatorial)', () => {
    const prefixes = ['', 'Parking: ', 'Կայանատեղի՝ ', 'Free ', 'Անվճար ', 'Free or '];
    const middles = [
      '$[Price]',
      '[Գին] դրամ',
      '(or $[Price])',
      '(կամ [Գին])',
      '[e.g., x]',
      '[Clinic Name]',
    ];
    const suffixes = ['', ' per night', ' / $[Price]', '.', ' (կամ [Գին] դրամ)'];
    for (const p of prefixes) {
      for (const m of middles) {
        for (const s of suffixes) {
          const { output } = sanitizeKnowledgeLine(`${p}${m}${s}`);
          if (output !== null) expect(containsPlaceholder(output)).toBe(false);
        }
      }
    }
  });
});

describe('sanitizeKnowledgeText', () => {
  it('filters line by line, keeps paragraphs and collapses blank runs', () => {
    const { text, counts } = sanitizeKnowledgeText(
      'Title\r\nPrice: $[Price]\r\n\r\n\r\nParking: Free (or $[Price])\nOpen daily\n\n',
    );
    expect(text).toBe('Title\n\nParking: Free\nOpen daily');
    expect(counts).toEqual({
      visible: 2,
      freeStripped: 1,
      hiddenPlaceholder: 1,
      hiddenDisabled: 0,
    });
  });

  it('returns empty text when everything is a placeholder', () => {
    expect(sanitizeKnowledgeText('$[Price]\n[Insert address]').text).toBe('');
  });
});

describe('client template edge cases', () => {
  const hidden = (line: string): void => {
    const result = sanitizeKnowledgeLine(line);
    expect(result, line).toEqual({ output: null, status: 'hidden_placeholder' });
  };

  it.each([
    '[Հեռախոսահամար]',
    'Call us: [Phone Number]',
    'Մենք գտնվում ենք [Քաղաքի/Տարածքի] կենտրոնում',
    '[Insert Address & Google Maps Link]',
    '[Specify check-in time]',
    '[Նշել, օրինակ՝ 14:00]',
    '[List Insurance Companies]',
    'Courts: [Count, e.g., 4 tennis courts]',
    'Lifts: [Units, e.g., 6 lifts]',
    'Սեղաններ՝ [Քանակ, օրինակ՝ 12 սեղան]',
    'Deposit: [Optional: Add your Payment Link]',
    'Կանխավճար՝ [Ոչ պարտադիր՝ ավելացրեք վճարման հղումը]',
    'Welcome to [Clinic Name]!',
    'Բարի գալուստ [Կլինիկայի Անվանում]',
    'Master [Stylist Name] — colourist',
    '[Բժշկի անունը] — սրտաբան',
    '[Hotel / Resort Name]',
  ])('hides %s', (line) => {
    hidden(line);
  });

  it('treats nested brackets as one placeholder (no leaked fragments)', () => {
    hidden('Համարներ՝ [օրինակ՝ 2 ստանդարտ համար [Գին] դրամ/գիշեր, 1 սյուիտ]');
    hidden('Կապ՝ [օրինակ՝ WhatsApp [Հեռախոսահամար]]');
    hidden('Rooms: [e.g., Standard — $[Price]/night [Count]]');
    expect(containsPlaceholder('Contact: [e.g., WhatsApp [Phone Number]]')).toBe(true);
    // Unclosed outer bracket: hidden to the end of the line.
    hidden('Rooms: [e.g., 2 Standard [Price] per night');
  });

  it('strips a placeholder alternative with extra text from a Free line', () => {
    expect(
      sanitizeKnowledgeLine('• Table Reservation — Free reservation (or $[Price] min spend)'),
    ).toEqual({
      output: '• Table Reservation — Free reservation',
      status: 'free_stripped',
    });
    expect(
      sanitizeKnowledgeLine('Սեղանի ամրագրում — Անվճար (կամ [Գին] դրամ մինիմալ պատվեր)'),
    ).toEqual({
      output: 'Սեղանի ամրագրում — Անվճար',
      status: 'free_stripped',
    });
  });

  it('hides a Free line when another placeholder remains after stripping', () => {
    hidden('Tables: [Count, e.g., 4 tables] — Free reservation (or $[Price] min spend)');
    hidden('Սեղաններ՝ [Քանակ, օրինակ՝ 4] — Անվճար (կամ [Գին] դրամ)');
  });

  it('hides a priced add-on with a "free" note cleanly', () => {
    hidden('• Extra Bed / Baby Crib (per night) — $[Price] (Baby crib free)');
    hidden('• Լրացուցիչ մահճակալ / մանկական օրորոց (մեկ գիշեր) — [Գին] դրամ (օրորոցն անվճար է)');
  });

  it('keeps ordinary brackets', () => {
    expect(sanitizeKnowledgeLine('Tag: [Friend / Referral] and see [1]').status).toBe('visible');
  });
});

describe('knowledge documents', () => {
  const doc: KbDocument = {
    version: 1,
    sections: [
      {
        id: 'about',
        heading: 'About',
        lines: [
          { id: 'a1', text: 'Open daily 10–20.', kind: 'fact', enabled: true },
          { id: 'a2', text: 'Address: [Insert address]', kind: 'fact', enabled: true },
        ],
      },
      {
        id: 'hidden',
        heading: 'Only placeholders',
        lines: [{ id: 'h1', text: 'Price: $[Price]', kind: 'fact', enabled: true }],
      },
      {
        id: 'promo',
        heading: 'Offers',
        lines: [
          { id: 'p1', text: '10% off on Mondays.', kind: 'promo', enabled: false },
          { id: 'p2', text: 'Parking: Free (or $[Price])', kind: 'fact', enabled: true },
        ],
      },
    ],
  };

  it('renders only visible lines and drops empty sections', () => {
    const result = sanitizeKnowledgeDocument(doc);
    expect(result.text).toBe('About\nOpen daily 10–20.\n\nOffers\nParking: Free');
    expect(result.hiddenCount).toBe(3);
    expect(result.sections.find((s) => s.id === 'hidden')?.heading).toBeNull();
    expect(containsPlaceholder(result.text)).toBe(false);
  });

  it('enabling a promo makes it visible', () => {
    const toggled = setKbLineEnabled(doc, 'p1', true);
    expect(toggled).not.toBeNull();
    if (toggled === null) return;
    expect(sanitizeKnowledgeDocument(toggled).text).toContain('10% off on Mondays.');
    // Pure: the input document is untouched.
    expect(doc.sections[2]?.lines[0]?.enabled).toBe(false);
  });

  it('only toggles known promo lines', () => {
    expect(setKbLineEnabled(doc, 'a1', false)).toBeNull();
    expect(setKbLineEnabled(doc, 'missing', true)).toBeNull();
  });

  it('a document of only placeholders renders to empty text', () => {
    const empty: KbDocument = {
      version: 1,
      sections: [
        {
          id: 's',
          heading: '[Clinic Name]',
          lines: [{ id: 'l', text: '$[Price]', kind: 'fact', enabled: true }],
        },
      ],
    };
    expect(sanitizeKnowledgeDocument(empty).text).toBe('');
  });

  it('schema rejects duplicate ids and unknown versions', () => {
    const dup = {
      version: 1,
      sections: [
        { id: 's', heading: 'A', lines: [{ id: 'x', text: 'a', kind: 'fact', enabled: true }] },
        { id: 't', heading: 'B', lines: [{ id: 'x', text: 'b', kind: 'fact', enabled: true }] },
      ],
    };
    expect(KbDocumentSchema.safeParse(dup).success).toBe(false);
    expect(KbDocumentSchema.safeParse({ ...doc, version: 2 }).success).toBe(false);
    expect(KbDocumentSchema.safeParse(doc).success).toBe(true);
  });
});
