/**
 * Legal entity metadata used by /privacy, /terms and the site footer.
 * Swap in the final registered details here — every page picks them up.
 */
export const LEGAL_CONFIG = {
  companyName: 'Stratosfera',
  productName: 'Stratosfera',
  domain: 'stratosfera.io',
  siteUrl: 'https://stratosfera.io',
  supportEmail: 'support@stratosfera.io',
  privacyEmail: 'privacy@stratosfera.io',
  /** ISO date of the current policy revision. */
  lastUpdated: '2026-12-11',
  /** Days within which verified deletion requests are completed. */
  deletionDays: 30,
} as const;
