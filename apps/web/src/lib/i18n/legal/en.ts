import { PLAN_TIERS, TRIAL_DAYS } from '@stratosfera/shared';
import { LEGAL_CONFIG as L } from '@/lib/legal-config';
import type { LegalDocuments } from './types';

const n = (value: number): string => new Intl.NumberFormat('en-US').format(value);

export const legalEn: LegalDocuments = {
  privacy: {
    title: 'Privacy Policy',
    intro: `This Privacy Policy explains how ${L.companyName} (“we”, “us”) collects, uses and protects personal data when businesses use the ${L.productName} AI administrator platform at ${L.domain} and when their customers message those businesses through connected channels.`,
    sections: [
      {
        id: 'roles',
        title: '1. Who is responsible for your data',
        paragraphs: [
          `For account data (the people who sign up and manage a workspace), ${L.companyName} is the data controller.`,
          `For conversation data of our business customers’ own clients (messages, names, booking details), the business is the controller and ${L.companyName} acts as a data processor on its documented instructions.`,
        ],
      },
      {
        id: 'data-collected',
        title: '2. Data we collect',
        paragraphs: ['Depending on how the service is used, we process:'],
        bullets: [
          'Account data: name, work email, hashed password, workspace name, role and settings.',
          'Business content: services, prices, working hours, AI instructions and uploaded knowledge-base documents.',
          'Conversation data from connected channels: messages, attachments, sender display name and channel identifiers, booking details.',
          'Calendar data: free/busy availability and the events our service creates in a connected Google Calendar.',
          'Technical data: IP address, browser user agent, correlation IDs and security logs.',
          'Billing data: plan and subscription status (payment card details are handled by Paddle and never reach our servers).',
        ],
      },
      {
        id: 'purposes',
        title: '3. How we use data',
        paragraphs: [
          'We use personal data only to provide, secure and improve the service: generating AI replies for the business, booking appointments, showing analytics to the business, preventing abuse, and complying with law.',
          'We do not sell personal data and we do not use our customers’ or their clients’ data to train general-purpose AI models.',
        ],
      },
      {
        id: 'isolation',
        title: '4. Multi-tenant isolation & encryption',
        paragraphs: [
          'Every workspace is logically isolated: database row-level security restricts each query to a single workspace, and the application connects with a role that cannot bypass these rules.',
        ],
        bullets: [
          'Data is encrypted in transit (TLS) and at rest by our hosting provider.',
          'OAuth tokens and API secrets for connected channels are additionally encrypted with AES-256-GCM before they are stored.',
          'Passwords are stored only as salted hashes; session cookies are HttpOnly and Secure.',
          'Access by our staff is limited to what is needed for support and security, and is logged.',
        ],
      },
      {
        id: 'google-limited-use',
        title: '5. Google API Services — Limited Use disclosure',
        paragraphs: [
          `When a business connects Google Calendar, ${L.productName} requests access only to the calendars it needs to check availability and create, update or cancel appointments booked through the service.`,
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
        title: '6. Meta (Instagram & WhatsApp) data processing & data deletion',
        paragraphs: [
          'When a business connects Instagram Direct or WhatsApp Business, we receive the messages its customers send to that business account, together with the sender’s profile name and identifier, through the official Meta Platform APIs. We use this data only to reply on behalf of that business and to show the conversation in its inbox.',
          'To request deletion of your data processed through Instagram or WhatsApp:',
        ],
        bullets: [
          `Email ${L.privacyEmail} with the subject “Data deletion request” and include your Instagram username or WhatsApp phone number and the name of the business you contacted.`,
          'Alternatively, remove the app in Instagram (Settings → Security → Apps and websites) — we then delete the access tokens and data associated with that connection.',
          `We confirm receipt, verify the request and delete the related messages, contact profile and tokens within ${String(L.deletionDays)} days, unless we must keep specific records by law. You will receive a confirmation code you can use to check the status.`,
        ],
        after: [
          'Businesses can also delete individual conversations, or their entire workspace, at any time.',
        ],
      },
      {
        id: 'subprocessors',
        title: '7. Subprocessors',
        paragraphs: [
          'We rely on carefully selected providers bound by data processing agreements:',
        ],
        bullets: [
          'OpenAI — generates AI replies and text embeddings (API data is not used to train OpenAI models).',
          'Cloud hosting & storage providers — run our servers, PostgreSQL database, Redis queue and encrypted file storage.',
          'Paddle — merchant of record for subscriptions, payments, invoicing and taxes.',
          'Resend — sends transactional emails such as account notifications.',
          'Meta and Google — only when a business connects their channels or calendar.',
        ],
        after: [
          'We will update this list before adding a new subprocessor that processes personal data.',
        ],
      },
      {
        id: 'transfers',
        title: '8. International transfers',
        paragraphs: [
          'Some providers process data outside your country. Where required, we rely on appropriate safeguards such as the European Commission’s Standard Contractual Clauses.',
        ],
      },
      {
        id: 'retention',
        title: '9. Data retention',
        bullets: [
          'Account and business content: for as long as the workspace is active.',
          'Conversations: until the business deletes them or closes the workspace.',
          'Test-chat (sandbox) sessions: until reset or deleted by the business.',
          `After workspace closure: deleted or anonymised within ${String(L.deletionDays)} days, except backups, which roll off within 35 days, and records we must keep by law (e.g. invoices).`,
          'Security logs: up to 12 months.',
        ],
        paragraphs: [],
      },
      {
        id: 'gdpr-rights',
        title: '10. Your rights (GDPR)',
        paragraphs: ['Subject to applicable law, you have the right to:'],
        bullets: [
          'access the personal data we hold about you;',
          'rectify inaccurate data;',
          'erase your data (“right to be forgotten”);',
          'restrict or object to processing;',
          'receive your data in a portable format;',
          'withdraw consent at any time, without affecting earlier processing;',
          'lodge a complaint with your local data protection authority.',
        ],
        after: [
          `To exercise these rights, contact ${L.privacyEmail}. If your data was collected by a business using ${L.productName}, we will forward your request to that business and assist it in responding. We answer within 30 days.`,
        ],
      },
      {
        id: 'children',
        title: '11. Children',
        paragraphs: [
          'The platform is intended for businesses and is not directed at children under 16. Businesses must not use it to knowingly collect children’s data without a valid legal basis.',
        ],
      },
      {
        id: 'changes',
        title: '12. Changes to this policy',
        paragraphs: [
          'We may update this policy. Material changes will be announced in the app or by email before they take effect. The date at the top shows the latest revision.',
        ],
      },
      {
        id: 'contact',
        title: '13. Contact',
        paragraphs: [
          `Privacy questions and requests: ${L.privacyEmail}. General support: ${L.supportEmail}.`,
        ],
      },
    ],
  },
  terms: {
    title: 'Terms of Service',
    intro: `These Terms govern your access to and use of ${L.productName} at ${L.domain}. By creating a workspace or using the service you agree to them on behalf of yourself and the business you represent.`,
    sections: [
      {
        id: 'service',
        title: '1. The service',
        paragraphs: [
          `${L.productName} is an AI administrator for service businesses. It answers customer messages on connected channels (such as Instagram Direct and WhatsApp Business), uses your services, prices and knowledge base to respond, books appointments in a connected calendar, and provides an inbox with human takeover, a live test chat and analytics. Features are released in phases and may differ between plans.`,
        ],
      },
      {
        id: 'accounts',
        title: '2. Accounts & workspace responsibility',
        bullets: [
          'You must provide accurate information and keep your credentials confidential.',
          'You are responsible for all activity in your workspace and for the roles (Owner, Admin, Agent) you assign to team members.',
          'You are responsible for the accuracy of the prices, hours, policies and documents you give the AI.',
          'You must have the right to connect each channel and calendar, and to process your customers’ data, including any notices or consents required by law.',
        ],
        paragraphs: [],
      },
      {
        id: 'plans',
        title: '3. Plans & fair-use limits',
        paragraphs: ['Each plan includes a monthly allowance of AI replies:'],
        bullets: [
          `Starter — $${String(PLAN_TIERS.STARTER.priceUsd)}/month: ${n(PLAN_TIERS.STARTER.aiRepliesPerMonth)} AI replies, Instagram Direct, 1 calendar.`,
          `Pro — $${String(PLAN_TIERS.PRO.priceUsd)}/month: ${n(PLAN_TIERS.PRO.aiRepliesPerMonth)} AI replies, Instagram + WhatsApp, voice-note transcription, 1 calendar.`,
          `Business VIP — $${String(PLAN_TIERS.BUSINESS_VIP.priceUsd)}/month: ${n(PLAN_TIERS.BUSINESS_VIP.aiRepliesPerMonth)} AI replies and ${n(PLAN_TIERS.BUSINESS_VIP.voiceRepliesPerMonth)} AI voice replies, Instagram + WhatsApp, multiple calendars.`,
        ],
        after: [
          'Allowances reset each billing month and do not roll over. If you consistently exceed your allowance we will contact you to upgrade; we may temporarily pause AI replies (your inbox keeps working) rather than charge unexpected overage fees. Test-chat (sandbox) replies do not count towards the allowance.',
        ],
      },
      {
        id: 'billing',
        title: `4. ${String(TRIAL_DAYS)}-day free trial, billing via Paddle & refunds`,
        bullets: [
          `New workspaces get a ${String(TRIAL_DAYS)}-day free trial. If you cancel before the trial ends you are not charged.`,
          'Our order process is conducted by our online reseller Paddle.com. Paddle is the Merchant of Record for all our orders and handles payments, invoicing, sales tax/VAT, and billing support.',
          'Subscriptions renew automatically each month until cancelled. You can cancel at any time; access continues until the end of the paid period.',
          'If you are not satisfied with your first paid month, you may request a full refund within 14 days of that charge. Other refunds are handled under Paddle’s Buyer Terms and applicable consumer law.',
          'We will give at least 30 days’ notice of price changes for existing subscriptions.',
        ],
        paragraphs: [],
      },
      {
        id: 'ai-disclaimer',
        title: '5. AI output disclaimer',
        paragraphs: [
          'AI replies are generated automatically and may occasionally be inaccurate or incomplete. The AI is instructed to rely only on your catalog and knowledge base, but you remain responsible for reviewing your configuration and for commitments made to your customers. The service does not provide medical, legal or financial advice, and you must not configure it to do so.',
        ],
      },
      {
        id: 'acceptable-use',
        title: '6. Acceptable use',
        paragraphs: ['You must not use the service to:'],
        bullets: [
          'send spam, unsolicited bulk messages or messages that breach Meta’s or WhatsApp’s policies;',
          'deceive customers into believing they are talking to a human when asked directly;',
          'process unlawful, harmful, discriminatory or infringing content;',
          'attempt to access other workspaces, probe or disrupt the platform, or reverse-engineer it;',
          'resell the service without our written permission.',
        ],
        after: [
          'We may suspend workspaces that violate these rules, with notice where practicable.',
        ],
      },
      {
        id: 'ip',
        title: '7. Intellectual property',
        paragraphs: [
          `You keep all rights to your content and your customers’ data. You grant us a limited licence to process it solely to provide the service. ${L.companyName} owns the platform, software, templates and brand; you receive a non-exclusive, non-transferable right to use them during your subscription.`,
        ],
      },
      {
        id: 'liability',
        title: '8. Limitation of liability',
        paragraphs: [
          `To the extent permitted by law, ${L.companyName} is not liable for indirect, incidental or consequential damages, lost profits or lost bookings, and our total liability for any claim is limited to the amounts you paid in the 12 months before the claim. Nothing in these Terms limits liability that cannot be limited by law.`,
          'The service is provided “as is”. Third-party channels and calendars (Meta, Google) may change or become unavailable outside our control.',
        ],
      },
      {
        id: 'termination',
        title: '9. Termination',
        paragraphs: [
          `You may close your workspace at any time. We may terminate for material breach. After closure your data is deleted as described in our Privacy Policy.`,
        ],
      },
      {
        id: 'changes',
        title: '10. Changes',
        paragraphs: [
          'We may update these Terms. Material changes will be announced at least 30 days in advance; continuing to use the service after they take effect means you accept them.',
        ],
      },
      {
        id: 'contact',
        title: '11. Contact',
        paragraphs: [`Questions about these Terms: ${L.supportEmail}.`],
      },
    ],
  },
};
