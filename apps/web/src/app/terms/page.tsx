import type { Metadata } from 'next';
import { LegalPage } from '@/components/legal/legal-page';

export const metadata: Metadata = {
  title: 'Terms of Service',
  description:
    'Terms governing Stratosfera: plans and fair-use limits, 7-day free trial, Paddle billing and refunds, AI output disclaimer and acceptable use.',
};

export default function TermsPage() {
  return <LegalPage kind="terms" />;
}
