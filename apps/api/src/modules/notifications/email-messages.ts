import type { LanguageCode, ReminderKind } from '@stratosfera/shared';

export interface ComposedEmail {
  subject: string;
  text: string;
}

export interface ReminderEmailInput {
  businessName: string;
  serviceName: string | null;
  /** Tenant-local `YYYY-MM-DD` and `HH:mm`. */
  localDate: string;
  localTime: string;
  businessAddress: string | null;
}

function lines(parts: readonly (string | null)[]): string {
  return parts.filter((p): p is string => p !== null).join('\n');
}

/** Localized pre-appointment reminder (24h / 2h). */
export function reminderEmail(
  locale: LanguageCode,
  kind: ReminderKind,
  input: ReminderEmailInput,
): ComposedEmail {
  const service = input.serviceName;
  const when = `${input.localDate} ${input.localTime}`;
  switch (locale) {
    case 'hy':
      return {
        subject: `Հիշեցում․ Ձեր այցը ${input.businessName}-ում ${kind === '24h' ? 'վաղը' : 'շուտով'}`,
        text: lines([
          'Բարև Ձեզ 😊',
          `Հիշեցնում ենք Ձեր այցի մասին ${input.businessName}-ում՝ ${when}${service === null ? '' : ` (${service})`}։`,
          input.businessAddress === null ? null : `Հասցե՝ ${input.businessAddress}`,
          'Եթե պլանները փոխվել են, խնդրում ենք տեղեկացնել մեզ։',
        ]),
      };
    case 'ru':
      return {
        subject: `Напоминание: ваш визит в ${input.businessName} ${kind === '24h' ? 'завтра' : 'скоро'}`,
        text: lines([
          'Здравствуйте 😊',
          `Напоминаем о вашем визите в ${input.businessName}: ${when}${service === null ? '' : ` (${service})`}.`,
          input.businessAddress === null ? null : `Адрес: ${input.businessAddress}`,
          'Если планы изменились, пожалуйста, сообщите нам.',
        ]),
      };
    case 'en':
      return {
        subject: `Reminder: your visit to ${input.businessName} ${kind === '24h' ? 'tomorrow' : 'soon'}`,
        text: lines([
          'Hi 😊',
          `This is a reminder of your visit to ${input.businessName} on ${when}${service === null ? '' : ` (${service})`}.`,
          input.businessAddress === null ? null : `Address: ${input.businessAddress}`,
          'If your plans changed, please let us know.',
        ]),
      };
  }
}

/** Subject line for engagement emails (the body is the localized engagement text). */
export function engagementEmailSubject(
  locale: LanguageCode,
  kind: 'follow_up' | 'review',
  businessName: string,
): string {
  switch (locale) {
    case 'hy':
      return kind === 'review'
        ? `Ինչպե՞ս անցավ Ձեր այցը ${businessName}-ում`
        : `${businessName}․ ազատ ժամեր Ձեզ համար`;
    case 'ru':
      return kind === 'review'
        ? `Как прошёл ваш визит в ${businessName}?`
        : `${businessName}: свободное время для вас`;
    case 'en':
      return kind === 'review'
        ? `How was your visit to ${businessName}?`
        : `${businessName}: free slots for you`;
  }
}

export interface WaitlistManagerEmailInput {
  businessName: string;
  customerName: string;
  serviceName: string | null;
  preferredDate: string | null;
  preferredTimeNote: string | null;
  /** Absolute dashboard URL of the waitlist tab. */
  dashboardUrl: string;
}

/**
 * Manager notification (EN or HY dashboard languages only). Carries the
 * customer's name so staff can act, but never their phone / email.
 */
export function waitlistManagerEmail(
  locale: 'en' | 'hy',
  input: WaitlistManagerEmailInput,
): ComposedEmail {
  const service = input.serviceName ?? (locale === 'hy' ? 'ցանկացած ծառայություն' : 'any service');
  const date = input.preferredDate ?? (locale === 'hy' ? 'ցանկացած օր' : 'any day');
  const time = input.preferredTimeNote === null ? '' : `, ${input.preferredTimeNote}`;
  if (locale === 'hy') {
    return {
      subject: `${input.businessName}․ նոր հաճախորդ սպասման ցուցակում`,
      text: lines([
        `${input.customerName}-ը միացել է սպասման ցուցակին։`,
        `Ծառայություն՝ ${service}`,
        `Նախընտրելի օր՝ ${date}${time}`,
        `Դիտել և կառավարել՝ ${input.dashboardUrl}`,
      ]),
    };
  }
  return {
    subject: `${input.businessName}: new customer on the waitlist`,
    text: lines([
      `${input.customerName} joined the waitlist.`,
      `Service: ${service}`,
      `Preferred day: ${date}${time}`,
      `View and manage: ${input.dashboardUrl}`,
    ]),
  };
}

export interface HandoffManagerEmailInput {
  businessName: string;
  customerName: string;
  channel: 'WHATSAPP' | 'INSTAGRAM';
  /** Absolute dashboard URL of the conversation in the Live Inbox. */
  inboxUrl: string;
}

/**
 * "A customer asked for a human" alert for OWNER / ADMIN (EN or HY). Names the
 * customer so staff can act, but never includes their phone, email or messages.
 */
export function handoffManagerEmail(
  locale: 'en' | 'hy',
  input: HandoffManagerEmailInput,
): ComposedEmail {
  const channel = input.channel === 'WHATSAPP' ? 'WhatsApp' : 'Instagram';
  if (locale === 'hy') {
    return {
      subject: `${input.businessName}․ հաճախորդը խնդրում է մենեջերի օգնությունը`,
      text: lines([
        `${input.customerName}-ը (${channel}) խնդրել է խոսել աշխատակցի հետ։ AI-ը դադարեցրել է պատասխանելը այս զրույցում։`,
        `Պատասխանել Live Inbox-ում՝ ${input.inboxUrl}`,
      ]),
    };
  }
  return {
    subject: `${input.businessName}: a customer asked for a human`,
    text: lines([
      `${input.customerName} (${channel}) asked to talk to a team member. The AI has paused in this conversation.`,
      `Reply in the Live Inbox: ${input.inboxUrl}`,
    ]),
  };
}

export interface QuotaAlertEmailInput {
  businessName: string;
  used: number;
  limit: number;
  /** Absolute dashboard URL of the Billing & Plan page. */
  billingUrl: string;
}

/**
 * Monthly AI quota alert for OWNER / ADMIN (EN or HY), sent at most once per
 * month per level. `100` means AI auto-replies are paused until the next month
 * or an upgrade; customer messages still arrive in the Inbox.
 */
export function quotaAlertEmail(
  locale: 'en' | 'hy',
  level: '80' | '100',
  input: QuotaAlertEmailInput,
): ComposedEmail {
  const usage = `${String(input.used)} / ${String(input.limit)}`;
  if (locale === 'hy') {
    return level === '100'
      ? {
          subject: `${input.businessName}․ AI պատասխանների ամսական սահմանաչափը սպառվել է`,
          text: lines([
            `Այս ամսվա AI պատասխանների սահմանաչափը սպառվել է (${usage})։`,
            'AI ավտոպատասխանները դադարեցված են։ Հաճախորդների նամակները շարունակում են հասնել Inbox, և Ձեր թիմը կարող է պատասխանել ձեռքով։',
            `Բարձրացնել փաթեթը՝ ${input.billingUrl}`,
          ]),
        }
      : {
          subject: `${input.businessName}․ օգտագործվել է AI պատասխանների 80%-ը`,
          text: lines([
            `Այս ամսվա AI պատասխանների ${usage}-ն արդեն օգտագործվել է։`,
            'Սահմանաչափին հասնելուց հետո AI-ը կդադարեցնի ավտոպատասխանները մինչև հաջորդ ամիս։',
            `Դիտել փաթեթները՝ ${input.billingUrl}`,
          ]),
        };
  }
  return level === '100'
    ? {
        subject: `${input.businessName}: monthly AI reply limit reached`,
        text: lines([
          `You have used this month's AI reply allowance (${usage}).`,
          'AI auto-replies are paused. Customer messages still arrive in your Inbox and your team can reply manually.',
          `Upgrade your plan: ${input.billingUrl}`,
        ]),
      }
    : {
        subject: `${input.businessName}: 80% of monthly AI replies used`,
        text: lines([
          `You have used ${usage} AI replies this month.`,
          'When the limit is reached, AI auto-replies pause until next month.',
          `Compare plans: ${input.billingUrl}`,
        ]),
      };
}

export interface FeedbackEmailInput {
  businessName: string;
  tenantId: string;
  userName: string;
  userEmail: string;
  role: string;
  page: string | null;
  message: string;
}

/** Plain-text "Feedback & Ideas" submission for the product team (English). */
export function feedbackEmail(input: FeedbackEmailInput): ComposedEmail {
  return {
    subject: `Feedback & Ideas — ${input.businessName}`,
    text: lines([
      `Business: ${input.businessName} (${input.tenantId})`,
      `From: ${input.userName} <${input.userEmail}> — ${input.role}`,
      input.page === null ? null : `Page: ${input.page}`,
      '',
      input.message,
    ]),
  };
}

export interface PasswordResetEmailInput {
  /** Absolute `${WEB_ORIGIN}/reset-password?token=…` link (single use). */
  resetUrl: string;
  /** Link lifetime in minutes. */
  expiresInMinutes: number;
}

/** Localized "reset your password" email. The link is the only secret in it. */
export function passwordResetEmail(
  locale: LanguageCode,
  input: PasswordResetEmailInput,
): ComposedEmail {
  const minutes = String(input.expiresInMinutes);
  switch (locale) {
    case 'hy':
      return {
        subject: 'Stratosfera․ գաղտնաբառի վերականգնում',
        text: lines([
          'Բարև Ձեզ,',
          'Մենք ստացել ենք Ձեր Stratosfera հաշվի գաղտնաբառը վերականգնելու հարցում։ Նոր գաղտնաբառ սահմանելու համար անցեք հղումով՝',
          input.resetUrl,
          `Հղումը գործում է ${minutes} րոպե և կարող է օգտագործվել միայն մեկ անգամ։`,
          'Եթե Դուք չեք ուղարկել այս հարցումը, պարզապես անտեսեք այս նամակը․ Ձեր գաղտնաբառը չի փոխվի։',
        ]),
      };
    case 'ru':
      return {
        subject: 'Stratosfera: восстановление пароля',
        text: lines([
          'Здравствуйте,',
          'Мы получили запрос на сброс пароля для вашего аккаунта Stratosfera. Чтобы задать новый пароль, перейдите по ссылке:',
          input.resetUrl,
          `Ссылка действует ${minutes} минут и может быть использована только один раз.`,
          'Если вы не запрашивали сброс пароля, просто проигнорируйте это письмо — ваш пароль не изменится.',
        ]),
      };
    case 'en':
      return {
        subject: 'Reset your Stratosfera password',
        text: lines([
          'Hi,',
          'We received a request to reset the password for your Stratosfera account. To choose a new password, open this link:',
          input.resetUrl,
          `The link is valid for ${minutes} minutes and can be used only once.`,
          "If you didn't request a password reset, you can safely ignore this email — your password will not change.",
        ]),
      };
  }
}
