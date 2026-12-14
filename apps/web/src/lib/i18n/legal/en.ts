import { PLAN_TIERS, TRIAL_DAYS } from '@stratosfera/shared';
import { LEGAL_CONFIG as L } from '@/lib/legal-config';
import type { LegalDocuments } from './types';

const n = (value: number): string => new Intl.NumberFormat('en-US').format(value);

export const legalEn: LegalDocuments = {
  privacy: {
    title: 'Privacy Policy',
    intro: `This Privacy Policy explains how ${L.companyName} (${L.domain}, hereinafter referred to as “We”, “Us”, or “Platform”) collects, uses, and protects the personal data of our users and their customers.`,
    sections: [
      {
        id: 'information-we-collect',
        title: '1. Information We Collect',
        paragraphs: [],
        bullets: [
          {
            term: 'Business Account Information',
            text: 'Name, email address, company name, and billing information (processed exclusively through our Merchant of Record, Paddle.com; we do not store credit card details).',
          },
          {
            term: 'Business Knowledge Base',
            text: 'Service lists, pricing, working hours, and website content provided by the business to train their AI assistant.',
          },
          {
            term: 'Customer Interaction Data',
            text: 'Messages, voice notes, and images sent via Instagram Direct and WhatsApp Business, as well as contact details (name, phone number, or email) voluntarily provided by customers for appointment booking.',
          },
        ],
      },
      {
        id: 'purposes',
        title: '2. How We Use Information',
        paragraphs: [],
        bullets: [
          'To provide and operate our 24/7 AI sales and booking assistant.',
          'To schedule, reschedule, or cancel appointments via Google Calendar.',
          'To send automated booking reminders and post-visit review requests.',
          'To improve platform performance and provide customer support.',
        ],
      },
      {
        id: 'data-protection',
        title: '3. Data Protection & Isolation',
        paragraphs: [],
        bullets: [
          'All business data is strictly isolated using a multi-tenant database architecture with Row-Level Security (RLS) and protected via SSL encryption.',
          'We never sell, rent, or share your data or your customers’ data with third parties for advertising purposes.',
          'Message processing relies on official API providers (OpenAI, Meta, Google) adhering to strict international data protection standards (GDPR).',
        ],
      },
      {
        id: 'gdpr-rights',
        title: '4. Your Rights & Contact',
        paragraphs: [
          `Users may request access to, correction of, or deletion of their account and all associated data at any time by contacting ${L.contactEmail}.`,
        ],
      },
      {
        id: 'google-limited-use',
        title: '5. Google API Services — Limited Use Disclosure',
        paragraphs: [
          `When a business connects Google Calendar, ${L.productName} requests access only to the calendars it needs to check availability and create, update or cancel appointments booked through the Platform.`,
          `${L.productName}’s use and transfer to any other app of information received from Google APIs will adhere to the Google API Services User Data Policy, including the Limited Use requirements.`,
        ],
        bullets: [
          'Google user data is used only to provide the booking features visible to the user.',
          'We do not transfer Google user data to third parties except as necessary to provide the service, to comply with law, or as part of a merger or acquisition with notice.',
          'We do not use Google user data for advertising, and we do not sell it.',
          'Humans do not read Google user data unless the user gives explicit consent, it is necessary for security or legal compliance, or the data is aggregated and anonymised.',
        ],
        after: [
          'You can revoke access at any time from your Google Account (Security → Third-party apps with account access) or by disconnecting Google Calendar in Stratosfera.',
        ],
      },
      {
        id: 'meta-data-deletion',
        title: '6. Meta (Instagram & WhatsApp) Data Processing & Deletion',
        paragraphs: [
          'When a business connects Instagram Direct or WhatsApp Business, we receive the messages its customers send to that business account, together with the sender’s profile name and identifier, through the official Meta Platform APIs. We use this data only to reply on behalf of that business and to show the conversation in its inbox.',
          'To request deletion of your data processed through Instagram or WhatsApp:',
        ],
        bullets: [
          `Email ${L.contactEmail} with the subject “Data deletion request” and include your Instagram username or WhatsApp phone number and the name of the business you contacted.`,
          'Alternatively, remove the app in Instagram (Settings → Security → Apps and websites) — we then delete the access tokens and data associated with that connection.',
          `We confirm receipt, verify the request and delete the related messages, contact profile and tokens within ${String(L.deletionDays)} days, unless we must keep specific records by law. You will receive a confirmation code you can use to check the status.`,
        ],
      },
      {
        id: 'subprocessors',
        title: '7. Service Providers',
        paragraphs: [
          'We rely on carefully selected providers bound by data processing agreements:',
        ],
        bullets: [
          {
            term: 'OpenAI',
            text: 'generates AI replies and text embeddings (API data is not used to train OpenAI models).',
          },
          {
            term: 'Meta and Google',
            text: 'only when a business connects its channels or calendar.',
          },
          {
            term: 'Paddle',
            text: 'Merchant of Record for subscriptions, payments, invoicing and taxes.',
          },
          { term: 'Resend', text: 'sends transactional emails such as account notifications.' },
          {
            term: 'Cloud hosting',
            text: 'runs our servers, database, queues and encrypted file storage.',
          },
        ],
      },
      {
        id: 'retention',
        title: '8. Data Retention',
        paragraphs: [],
        bullets: [
          'Account and business content: for as long as the workspace is active.',
          'Conversations: until the business deletes them or closes the workspace.',
          `After workspace closure: deleted or anonymised within ${String(L.deletionDays)} days, except backups, which roll off within 35 days, and records we must keep by law (e.g. invoices).`,
          'Security logs: up to 12 months.',
        ],
      },
    ],
  },
  terms: {
    title: 'Terms of Service',
    intro: `Welcome to ${L.productName} (${L.domain}). By registering for an account or using our platform, you agree to be bound by these Terms of Service.`,
    sections: [
      {
        id: 'service',
        title: '1. Service Description',
        paragraphs: [
          `${L.productName} provides a 24/7 AI-powered sales and appointment booking software-as-a-service (SaaS) platform for service businesses across Instagram Direct and WhatsApp Business.`,
        ],
      },
      {
        id: 'billing',
        title: '2. Subscriptions, Free Trial & Billing',
        paragraphs: [],
        bullets: [
          {
            term: 'Free Trial',
            text: `New accounts include a ${String(TRIAL_DAYS)}-day free trial. You may cancel your subscription at any time before the trial ends to avoid being charged.`,
          },
          {
            term: 'Paid Plans',
            text: 'Subscriptions are billed monthly via our Merchant of Record, Paddle.com, according to your selected plan (Starter, Pro, or Business VIP).',
          },
          {
            term: 'Usage Limits',
            text: `Each plan includes a monthly allocation of AI responses (Starter: ${n(PLAN_TIERS.STARTER.aiRepliesPerMonth)}, Pro: ${n(PLAN_TIERS.PRO.aiRepliesPerMonth)}, Business VIP: ${n(PLAN_TIERS.BUSINESS_VIP.aiRepliesPerMonth)}). Notifications are sent at 80% and 100% usage.`,
          },
        ],
      },
      {
        id: 'cancellation-refunds',
        title: '3. Cancellation & Refund Policy',
        paragraphs: [],
        bullets: [
          {
            term: 'Cancellation',
            text: 'You may cancel your subscription at any time. Canceling stops future billing while maintaining your access until the end of the current billing cycle.',
          },
          {
            term: 'Refunds',
            text: `Payments are processed by our Merchant of Record, Paddle.com, and are subject to Paddle’s Buyer Terms. Customers may request a full refund within 14 days of their initial purchase in accordance with Paddle’s refund policy by contacting ${L.contactEmail} or Paddle Support. After the 14-day period, payments are non-refundable and no partial refunds are issued for unused time.`,
          },
        ],
      },
      {
        id: 'responsibilities',
        title: '4. User Responsibilities',
        paragraphs: [],
        bullets: [
          'You are responsible for the accuracy of the pricing, policies, and service information uploaded to your AI Knowledge Base.',
          'You agree to use the platform in compliance with Meta (Instagram/WhatsApp) policies and anti-spam regulations.',
        ],
      },
      {
        id: 'liability',
        title: '5. Limitation of Liability',
        paragraphs: [
          `${L.productName} is provided “as is.” While we strive for 99.9% uptime and accurate AI responses, we are not liable for indirect business losses, missed appointments due to third-party API outages (Meta, Google, OpenAI), or incorrect data provided by the user.`,
        ],
      },
      {
        id: 'contact',
        title: '6. Contact',
        paragraphs: [`For any questions regarding these Terms, contact us at ${L.contactEmail}.`],
      },
    ],
  },
};
