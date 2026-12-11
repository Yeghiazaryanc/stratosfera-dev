import type { Metadata } from 'next';
import { LandingNav } from '@/components/landing/landing-nav';
import {
  CtaSection,
  FeaturesSection,
  Hero,
  IndustriesSection,
  PricingSection,
  RoiSection,
} from '@/components/landing/landing-sections';
import { SiteFooter } from '@/components/landing/site-footer';

export const metadata: Metadata = {
  title: { absolute: 'Stratosfera — AI Administrator for Service Businesses' },
  description:
    '24/7 multilingual AI administrator for Instagram and WhatsApp: answers customers in Armenian, Russian and English, quotes real prices and books appointments.',
};

export default function HomePage() {
  return (
    <div className="min-h-dvh overflow-x-hidden bg-background">
      <LandingNav />
      <main>
        <Hero />
        <FeaturesSection />
        <IndustriesSection />
        <RoiSection />
        <PricingSection />
        <CtaSection />
      </main>
      <SiteFooter />
    </div>
  );
}
