import type { Metadata } from 'next';
import { LegalPage } from '@/components/legal/legal-page';

export const metadata: Metadata = {
  title: 'Privacy Policy',
  description:
    'How Stratosfera collects, uses and protects personal data, including Google API Limited Use and Meta data deletion instructions.',
};

export default function PrivacyPage() {
  return <LegalPage kind="privacy" />;
}
