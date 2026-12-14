/** A plain bullet, or a bullet led by a bold term (e.g. "Free Trial: …"). */
export type LegalBullet = string | { term: string; text: string };

export interface LegalSection {
  /** Stable anchor id — identical across locales. */
  id: string;
  title: string;
  paragraphs: readonly string[];
  bullets?: readonly LegalBullet[];
  /** Optional paragraphs rendered after the bullet list. */
  after?: readonly string[];
}

export interface LegalDocument {
  title: string;
  intro: string;
  sections: readonly LegalSection[];
}

export interface LegalDocuments {
  privacy: LegalDocument;
  terms: LegalDocument;
}
