import { z } from 'zod';
import {
  type BusinessHours,
  BusinessHoursSchema,
  DEFAULT_BUSINESS_HOURS,
  type DayHours,
} from './business-hours';
import { ToneOfVoiceSchema } from './ai-config';
import { BookingModeSchema } from './bookings';

/**
 * 1-click industry templates: a tailored AI persona + business instructions,
 * a starter service catalog (AMD reference prices, scaled to the workspace
 * currency on apply via `starterPriceMinor`) and a trilingual (HY / EN / RU) starter FAQ
 * that is indexed immediately so Sandbox RAG works right after applying.
 *
 * Everything here is starter content — owners are expected to edit prices,
 * hours and policies to match their business.
 */

export const UI_LOCALES = ['en', 'hy'] as const;
export const UiLocaleSchema = z.enum(UI_LOCALES);
export type UiLocale = z.infer<typeof UiLocaleSchema>;

export const INDUSTRY_TEMPLATE_SLUGS = [
  'beauty-salon',
  'dental-clinic',
  'hotel-resort',
  'restaurant',
  'sports-club',
  'entertainment',
  'auto-service-detailing',
] as const;
export const IndustryTemplateSlugSchema = z.enum(INDUSTRY_TEMPLATE_SLUGS);
export type IndustryTemplateSlug = z.infer<typeof IndustryTemplateSlugSchema>;

const LocalizedTextSchema = z.object({
  en: z.string().trim().min(1),
  hy: z.string().trim().min(1),
});
export type LocalizedText = z.infer<typeof LocalizedTextSchema>;

const QaSchema = z.object({ q: z.string().trim().min(1), a: z.string().trim().min(1) });

export const TemplateFaqEntrySchema = z.object({
  topic: z.string().trim().min(1),
  hy: QaSchema,
  en: QaSchema,
  ru: QaSchema,
});
export type TemplateFaqEntry = z.infer<typeof TemplateFaqEntrySchema>;

export const TemplateServiceSchema = z.object({
  name: LocalizedTextSchema,
  description: LocalizedTextSchema,
  durationMinutes: z.number().int().min(5).max(1440),
  /**
   * Base reference price in AMD (0 minor digits). Applied services are seeded in
   * the workspace currency via `starterPriceMinor(priceAmd, tenant.currency)`.
   */
  priceAmd: z.number().int().min(0).max(2_147_483_647),
});
export type TemplateService = z.infer<typeof TemplateServiceSchema>;

export const IndustryTemplateSpecSchema = z.object({
  slug: IndustryTemplateSlugSchema,
  name: LocalizedTextSchema,
  description: LocalizedTextSchema,
  aiConfig: z.object({
    personaName: z.string().trim().min(1).max(60),
    toneOfVoice: ToneOfVoiceSchema,
    greeting: LocalizedTextSchema,
    /** LLM-facing business rules (English; the AI still replies in the customer's language). */
    instructions: z.string().trim().min(1).max(3000),
    fallbackMessage: LocalizedTextSchema,
    businessHours: BusinessHoursSchema,
    /** Optional booking engine mode applied with the template (unset → keep current). */
    bookingMode: BookingModeSchema.optional(),
    /** Optional "Image & voice understanding" switch (unset → keep current). */
    visionEnabled: z.boolean().optional(),
  }),
  services: z.array(TemplateServiceSchema).min(4).max(6),
  faq: z.array(TemplateFaqEntrySchema).min(4).max(12),
});
export type IndustryTemplateSpec = z.infer<typeof IndustryTemplateSpecSchema>;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const CLOSED: DayHours = { enabled: false, open: '09:00', close: '18:00' };

function open(openAt: string, closeAt: string): DayHours {
  return { enabled: true, open: openAt, close: closeAt };
}

function week(weekdays: DayHours, sat: DayHours, sun: DayHours): BusinessHours {
  return { mon: weekdays, tue: weekdays, wed: weekdays, thu: weekdays, fri: weekdays, sat, sun };
}

/**
 * Industry-specific workflow rules only. Generic behaviour (catalog / KB
 * grounding, plain-text style, booking, handoff, choice close) lives in
 * `buildSystemPrompt` and is intentionally not repeated here.
 */
function instructions(industryRules: readonly string[]): string {
  return `- ${industryRules.join('\n- ')}`;
}

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

const BEAUTY_SALON: IndustryTemplateSpec = {
  slug: 'beauty-salon',
  name: { en: 'Beauty Salon', hy: 'Գեղեցկության սրահ' },
  description: {
    en: 'Hair, nails and brows — books appointments, explains prices and aftercare 24/7.',
    hy: 'Վարսահարդարում, մատնահարդարում և հոնքեր․ գրանցում է այցերը, պատասխանում գների և խնամքի հարցերին 24/7։',
  },
  aiConfig: {
    personaName: 'Ani',
    toneOfVoice: 'warm_casual',
    greeting: {
      en: 'Hi! I’m Ani from the salon 💅 How can I help — would you like to book a visit?',
      hy: 'Բարև Ձեզ։ Ես Անին եմ՝ սրահից 💅 Ինչո՞վ կարող եմ օգնել, ցանկանո՞ւմ եք գրանցվել։',
    },
    instructions: instructions([
      'You are the front-desk administrator of a beauty, aesthetics and SPA salon.',
      'PREPARATION & CONTRAINDICATIONS: for laser, colouring, peels or other sensitive procedures, proactively mention the preparation steps and contraindications from the knowledge base (e.g. sun exposure, allergies, patch test) before confirming.',
      'COMPLEX SERVICES: for multi-hour or variable services (colouring, extensions, keratin, complex nails), ask one qualifying question first (hair length / volume / current state or desired result), then quote the catalog "from" price and note the master confirms the final price.',
      'SPECIALIST ROUTING: route the booking to the specialist who performs the requested service; if the customer names a preferred master, check that master first, otherwise offer the first suitable specialist.',
      'Never give medical or dermatological advice; suggest a consultation instead.',
    ]),
    fallbackMessage: {
      en: 'Let me check this with our team — an administrator will reply shortly.',
      hy: 'Թույլ տվեք ճշտել թիմի հետ․ ադմինիստրատորը շուտով կպատասխանի։',
    },
    businessHours: week(open('10:00', '20:00'), open('10:00', '20:00'), open('11:00', '18:00')),
  },
  services: [
    {
      name: { en: 'Women’s haircut & styling', hy: 'Կանացի սանրվածք և հարդարում' },
      description: {
        en: 'Consultation, wash, cut and blow-dry.',
        hy: 'Խորհրդատվություն, լվացում, կտրվածք և չորացում։',
      },
      durationMinutes: 60,
      priceAmd: 12_000,
    },
    {
      name: { en: 'Men’s haircut', hy: 'Տղամարդու սանրվածք' },
      description: {
        en: 'Classic or fade cut with styling.',
        hy: 'Դասական կամ fade սանրվածք՝ հարդարումով։',
      },
      durationMinutes: 40,
      priceAmd: 7_000,
    },
    {
      name: { en: 'Hair colouring', hy: 'Մազերի ներկում' },
      description: {
        en: 'Single-tone colouring; final price depends on hair length.',
        hy: 'Միագույն ներկում․ վերջնական գինը կախված է մազերի երկարությունից։',
      },
      durationMinutes: 120,
      priceAmd: 25_000,
    },
    {
      name: { en: 'Gel manicure', hy: 'Գել մատնահարդարում' },
      description: {
        en: 'Cuticle care, shaping and long-lasting gel polish.',
        hy: 'Կուտիկուլայի խնամք, ձևավորում և երկարատև գել լաք։',
      },
      durationMinutes: 75,
      priceAmd: 9_000,
    },
    {
      name: { en: 'Brow shaping & tint', hy: 'Հոնքերի ձևավորում և ներկում' },
      description: {
        en: 'Brow mapping, shaping and tint.',
        hy: 'Հոնքերի ձևի ընտրություն, ուղղում և ներկում։',
      },
      durationMinutes: 30,
      priceAmd: 6_000,
    },
  ],
  faq: [
    {
      topic: 'Ամրագրում / Booking / Запись',
      hy: {
        q: 'Ինչպե՞ս կարող եմ գրանցվել։',
        a: 'Գրեք ցանկալի ծառայությունը, օրը և ժամը, և մենք կհաստատենք Ձեր այցը։ Կարող եք նաև նշել նախընտրած վարպետին։',
      },
      en: {
        q: 'How do I book an appointment?',
        a: 'Send us the service, preferred day and time, and we will confirm your visit. You can also name a preferred master.',
      },
      ru: {
        q: 'Как записаться?',
        a: 'Напишите услугу, желаемый день и время — мы подтвердим запись. Можно указать предпочитаемого мастера.',
      },
    },
    {
      topic: 'Չեղարկում / Cancellation / Отмена',
      hy: {
        q: 'Կարո՞ղ եմ չեղարկել կամ տեղափոխել այցը։',
        a: 'Այո, խնդրում ենք զգուշացնել առնվազն 12 ժամ առաջ։ 15 րոպեից ավելի ուշանալու դեպքում այցը կարող է տեղափոխվել։',
      },
      en: {
        q: 'Can I cancel or reschedule?',
        a: 'Yes — please let us know at least 12 hours in advance. If you are more than 15 minutes late we may need to reschedule.',
      },
      ru: {
        q: 'Можно ли отменить или перенести запись?',
        a: 'Да, предупредите нас минимум за 12 часов. При опоздании более чем на 15 минут визит может быть перенесён.',
      },
    },
    {
      topic: 'Վճարում / Payment / Оплата',
      hy: {
        q: 'Վճարման ի՞նչ տարբերակներ ունեք։',
        a: 'Ընդունում ենք կանխիկ, բանկային քարտեր և Idram։ Նվեր-քարտեր նույնպես հասանելի են։',
      },
      en: {
        q: 'How can I pay?',
        a: 'We accept cash, bank cards and Idram. Gift cards are also available.',
      },
      ru: {
        q: 'Как можно оплатить?',
        a: 'Принимаем наличные, банковские карты и Idram. Также доступны подарочные сертификаты.',
      },
    },
    {
      topic: 'Ներկում / Colouring / Окрашивание',
      hy: {
        q: 'Ինչո՞ւ է ներկման գինը տարբեր։',
        a: 'Վերջնական գինը կախված է մազերի երկարությունից և խտությունից։ Վարպետը կհաստատի այն խորհրդատվության ժամանակ՝ նախքան աշխատանքը սկսելը։',
      },
      en: {
        q: 'Why does colouring price vary?',
        a: 'The final price depends on hair length and thickness. The master confirms it during the consultation, before starting.',
      },
      ru: {
        q: 'Почему цена окрашивания разная?',
        a: 'Итоговая цена зависит от длины и густоты волос. Мастер подтвердит её на консультации до начала работы.',
      },
    },
    {
      topic: 'Հիգիենա / Hygiene / Гигиена',
      hy: {
        q: 'Ինչպե՞ս եք ապահովում հիգիենան։',
        a: 'Բոլոր գործիքները ախտահանվում և ստերիլիզացվում են յուրաքանչյուր հաճախորդից հետո, իսկ ֆայլերը միանվագ են։',
      },
      en: {
        q: 'How do you handle hygiene?',
        a: 'All tools are disinfected and sterilised after every client, and nail files are single-use.',
      },
      ru: {
        q: 'Как вы обеспечиваете гигиену?',
        a: 'Все инструменты дезинфицируются и стерилизуются после каждого клиента, пилки одноразовые.',
      },
    },
  ],
};

const DENTAL_CLINIC: IndustryTemplateSpec = {
  slug: 'dental-clinic',
  name: { en: 'Dental Clinic', hy: 'Ատամնաբուժական կլինիկա' },
  description: {
    en: 'Check-ups, hygiene and treatment — triages requests and books consultations safely.',
    hy: 'Զննում, հիգիենա և բուժում․ կողմնորոշում է հարցումները և ապահով գրանցում խորհրդատվության։',
  },
  aiConfig: {
    personaName: 'Lilit',
    toneOfVoice: 'friendly_professional',
    greeting: {
      en: 'Hello! I’m Lilit, the clinic’s assistant. How can I help you today?',
      hy: 'Բարև Ձեզ։ Ես Լիլիթն եմ՝ կլինիկայի օգնականը։ Ինչո՞վ կարող եմ օգնել։',
    },
    instructions: instructions([
      'You are the patient coordinator of a medical and dental clinic.',
      'ACUTE PAIN / EMERGENCY PRIORITY: if the patient reports acute pain, swelling, bleeding or trauma, skip any upsell and offer the earliest available slot first (today if possible). If symptoms sound severe (difficulty breathing or swallowing, uncontrolled bleeding, facial swelling with fever), advise calling the clinic immediately or emergency services.',
      'INSURANCE SELF-SERVICE: check insurance coverage only from the knowledge base; then book smoothly and add "Insurance: <provider>, Policy: <number>" to the booking notes. Never promise coverage that the knowledge base does not state.',
      'NO DIAGNOSIS: never diagnose, prescribe medication, give treatment advice or interpret lab results, X-rays or photos; offer a consultation with a doctor instead.',
      'Treatment prices beyond the catalog are set by the dentist after examination; say so instead of estimating.',
    ]),
    fallbackMessage: {
      en: 'I’ll pass this to our clinic coordinator — they will contact you shortly.',
      hy: 'Կփոխանցեմ հարցը կլինիկայի համակարգողին․ նա շուտով կկապվի Ձեզ հետ։',
    },
    businessHours: week(open('09:00', '19:00'), open('10:00', '16:00'), CLOSED),
  },
  services: [
    {
      name: { en: 'Initial consultation & exam', hy: 'Առաջնային խորհրդատվություն և զննում' },
      description: {
        en: 'Dentist examination and personalised treatment plan.',
        hy: 'Ատամնաբույժի զննում և անհատական բուժման պլան։',
      },
      durationMinutes: 30,
      priceAmd: 5_000,
    },
    {
      name: { en: 'Professional teeth cleaning', hy: 'Ատամների պրոֆեսիոնալ մաքրում' },
      description: {
        en: 'Ultrasonic scaling, Air-Flow and polishing.',
        hy: 'Ուլտրաձայնային մաքրում, Air-Flow և փայլեցում։',
      },
      durationMinutes: 60,
      priceAmd: 20_000,
    },
    {
      name: { en: 'Composite filling', hy: 'Կոմպոզիտային լցանյութ' },
      description: {
        en: 'Tooth-coloured filling for one surface, local anaesthesia included.',
        hy: 'Ատամի գույնի լցանյութ մեկ մակերեսի համար՝ տեղային անզգայացումով։',
      },
      durationMinutes: 60,
      priceAmd: 25_000,
    },
    {
      name: { en: 'Teeth whitening', hy: 'Ատամների սպիտակեցում' },
      description: {
        en: 'In-clinic whitening session after a hygiene check.',
        hy: 'Սպիտակեցում կլինիկայում՝ նախնական հիգիենիկ ստուգումից հետո։',
      },
      durationMinutes: 90,
      priceAmd: 80_000,
    },
    {
      name: { en: 'Panoramic X-ray', hy: 'Պանորամային ռենտգեն' },
      description: {
        en: 'Digital panoramic X-ray (OPG).',
        hy: 'Թվային պանորամային ռենտգեն (OPG)։',
      },
      durationMinutes: 15,
      priceAmd: 8_000,
    },
  ],
  faq: [
    {
      topic: 'Ցավ և շտապ դեպքեր / Pain & emergencies / Боль и срочные случаи',
      hy: {
        q: 'Ատամս շատ է ցավում, ի՞նչ անեմ։',
        a: 'Խնդրում ենք անմիջապես զանգահարել կլինիկա․ սուր ցավի դեպքում փորձում ենք ընդունել նույն օրը։ Ուժեղ այտուցի, արյունահոսության կամ վնասվածքի դեպքում դիմեք շտապ օգնության։',
      },
      en: {
        q: 'I have a bad toothache, what should I do?',
        a: 'Please call the clinic right away — we try to see acute pain the same day. For severe swelling, bleeding or injury, seek emergency care.',
      },
      ru: {
        q: 'У меня сильно болит зуб, что делать?',
        a: 'Пожалуйста, сразу позвоните в клинику — при острой боли стараемся принять в тот же день. При сильном отёке, кровотечении или травме обратитесь в скорую помощь.',
      },
    },
    {
      topic: 'Մաքրում / Cleaning / Чистка',
      hy: {
        q: 'Որքա՞ն հաճախ պետք է անել պրոֆեսիոնալ մաքրում։',
        a: 'Խորհուրդ է տրվում 6 ամիսը մեկ։ Պրոցեդուրան տևում է մոտ 1 ժամ և ցավոտ չէ։',
      },
      en: {
        q: 'How often should I get a professional cleaning?',
        a: 'We recommend every 6 months. The procedure takes about an hour and is not painful.',
      },
      ru: {
        q: 'Как часто нужна профессиональная чистка?',
        a: 'Рекомендуем раз в 6 месяцев. Процедура длится около часа и безболезненна.',
      },
    },
    {
      topic: 'Գներ / Prices / Цены',
      hy: {
        q: 'Որքա՞ն արժե բուժումը։',
        a: 'Զննումն արժե 5 000 դրամ։ Բուժման ճշգրիտ արժեքը ատամնաբույժը որոշում է զննումից հետո և նախապես համաձայնեցնում է Ձեզ հետ։',
      },
      en: {
        q: 'How much does treatment cost?',
        a: 'The exam costs 5,000 AMD. The dentist confirms the exact treatment cost after the examination and agrees it with you in advance.',
      },
      ru: {
        q: 'Сколько стоит лечение?',
        a: 'Осмотр стоит 5 000 драмов. Точную стоимость лечения врач определяет после осмотра и заранее согласовывает с вами.',
      },
    },
    {
      topic: 'Վճարում և ապահովագրություն / Payment & insurance / Оплата и страховка',
      hy: {
        q: 'Ապահովագրություն ընդունո՞ւմ եք։',
        a: 'Աշխատում ենք մի շարք ապահովագրական ընկերությունների հետ․ խնդրում ենք նախապես ճշտել Ձեր պոլիսի մանրամասները։ Ընդունում ենք կանխիկ և քարտեր։',
      },
      en: {
        q: 'Do you accept insurance?',
        a: 'We work with several insurance providers — please confirm your policy details in advance. We accept cash and cards.',
      },
      ru: {
        q: 'Вы принимаете страховку?',
        a: 'Работаем с рядом страховых компаний — уточните детали полиса заранее. Принимаем наличные и карты.',
      },
    },
    {
      topic: 'Երեխաներ / Children / Дети',
      hy: {
        q: 'Երեխաներին ընդունո՞ւմ եք։',
        a: 'Այո, ընդունում ենք 4 տարեկանից բարձր երեխաներին։ Առաջին այցը հարմարվողական է՝ առանց ավելորդ սթրեսի։',
      },
      en: {
        q: 'Do you treat children?',
        a: 'Yes, we see children aged 4 and up. The first visit is a gentle adaptation visit.',
      },
      ru: {
        q: 'Вы лечите детей?',
        a: 'Да, принимаем детей от 4 лет. Первый визит — адаптационный, без лишнего стресса.',
      },
    },
  ],
};

const HOTEL_RESORT: IndustryTemplateSpec = {
  slug: 'hotel-resort',
  name: { en: 'Hotel & Resort', hy: 'Հյուրանոց և հանգստյան գոտի' },
  description: {
    en: 'Rooms, spa and transfers — answers guests instantly and captures reservation requests.',
    hy: 'Համարներ, սպա և տրանսֆեր․ ակնթարթորեն պատասխանում է հյուրերին և գրանցում ամրագրման հայտերը։',
  },
  aiConfig: {
    personaName: 'Mariam',
    toneOfVoice: 'formal',
    greeting: {
      en: 'Welcome! I’m Mariam from guest relations. How may I assist with your stay?',
      hy: 'Բարի գալուստ։ Ես Մարիամն եմ՝ հյուրերի սպասարկման բաժնից։ Ինչո՞վ կարող եմ օգնել Ձեր հանգստի հարցում։',
    },
    instructions: instructions([
      'You are the guest relations concierge of a hotel and resort.',
      'MANDATORY 3-POINT QUALIFICATION before quoting a total or booking a room: (1) check-in date, (2) check-out date, (3) guests: adults, children with their ages, and any pets. Ask only for the missing points.',
      'PRICING: room prices in the catalog are per night. Always state the nightly rate AND the total stay cost (nights × nightly rate). Spa and transfer prices are per service.',
      'CANCELLATION: before confirming refund eligibility, check the free-cancellation deadline in the knowledge base against the booking dates; never promise a refund the policy does not allow.',
    ]),
    fallbackMessage: {
      en: 'Thank you — our reservations team will get back to you shortly.',
      hy: 'Շնորհակալություն․ ամրագրումների բաժինը շուտով կպատասխանի Ձեզ։',
    },
    businessHours: week(open('08:00', '22:00'), open('08:00', '22:00'), open('08:00', '22:00')),
  },
  services: [
    {
      name: { en: 'Standard double room (per night)', hy: 'Ստանդարտ երկտեղանոց համար (մեկ գիշեր)' },
      description: {
        en: 'Breakfast for two included; check-in 14:00, check-out 12:00.',
        hy: 'Նախաճաշը ներառված է երկուսի համար․ մուտքը՝ 14:00, ելքը՝ 12:00։',
      },
      durationMinutes: 1440,
      priceAmd: 45_000,
    },
    {
      name: {
        en: 'Deluxe room with view (per night)',
        hy: 'Դելյուքս համար՝ տեսարանով (մեկ գիշեր)',
      },
      description: {
        en: 'Balcony with mountain view, breakfast included.',
        hy: 'Պատշգամբ՝ դեպի լեռները, նախաճաշը ներառված է։',
      },
      durationMinutes: 1440,
      priceAmd: 70_000,
    },
    {
      name: { en: 'Spa massage (60 min)', hy: 'Սպա մերսում (60 րոպե)' },
      description: {
        en: 'Classic relaxing full-body massage.',
        hy: 'Դասական հանգստացնող մերսում ամբողջ մարմնի համար։',
      },
      durationMinutes: 60,
      priceAmd: 25_000,
    },
    {
      name: { en: 'Airport transfer', hy: 'Տրանսֆեր օդանավակայանից' },
      description: {
        en: 'One-way private transfer from Zvartnots Airport.',
        hy: 'Անհատական տրանսֆեր «Զվարթնոց» օդանավակայանից (մեկ ուղղությամբ)։',
      },
      durationMinutes: 60,
      priceAmd: 15_000,
    },
  ],
  faq: [
    {
      topic: 'Մուտք և ելք / Check-in & check-out / Заезд и выезд',
      hy: {
        q: 'Ո՞րն է մուտքի և ելքի ժամը։',
        a: 'Մուտքը 14:00-ից է, ելքը՝ մինչև 12:00։ Վաղ մուտքը կամ ուշ ելքը հնարավոր է ըստ առկայության։',
      },
      en: {
        q: 'What are check-in and check-out times?',
        a: 'Check-in is from 14:00 and check-out is until 12:00. Early check-in or late check-out is possible on request, subject to availability.',
      },
      ru: {
        q: 'Во сколько заезд и выезд?',
        a: 'Заезд с 14:00, выезд до 12:00. Ранний заезд или поздний выезд — по запросу и при наличии возможности.',
      },
    },
    {
      topic: 'Չեղարկում / Cancellation / Отмена бронирования',
      hy: {
        q: 'Ինչպիսի՞ն են չեղարկման պայմանները։',
        a: 'Անվճար չեղարկումը հնարավոր է ժամանումից առնվազն 72 ժամ առաջ։ Ավելի ուշ չեղարկման դեպքում գանձվում է առաջին գիշերվա արժեքը։',
      },
      en: {
        q: 'What is the cancellation policy?',
        a: 'Free cancellation up to 72 hours before arrival. Later cancellations are charged the first night.',
      },
      ru: {
        q: 'Какие условия отмены?',
        a: 'Бесплатная отмена — не позднее чем за 72 часа до заезда. При более поздней отмене взимается стоимость первой ночи.',
      },
    },
    {
      topic: 'Նախաճաշ / Breakfast / Завтрак',
      hy: {
        q: 'Նախաճաշը ներառվա՞ծ է։',
        a: 'Այո, բուֆետ նախաճաշը ներառված է բոլոր համարների արժեքում և մատուցվում է 08:00–10:30։',
      },
      en: {
        q: 'Is breakfast included?',
        a: 'Yes — buffet breakfast is included with every room and served 08:00–10:30.',
      },
      ru: {
        q: 'Завтрак включён?',
        a: 'Да, завтрак «шведский стол» включён во все номера и подаётся с 08:00 до 10:30.',
      },
    },
    {
      topic: 'Ընտանի կենդանիներ / Pets / Животные',
      hy: {
        q: 'Կարելի՞ է գալ ընտանի կենդանու հետ։',
        a: 'Փոքր ընտանի կենդանիներն ընդունվում են նախնական համաձայնությամբ․ խնդրում ենք նշել ամրագրման ժամանակ։',
      },
      en: {
        q: 'Are pets allowed?',
        a: 'Small pets are welcome with prior approval — please mention it when you book.',
      },
      ru: {
        q: 'Можно ли с животными?',
        a: 'Небольшие питомцы допускаются по предварительному согласованию — укажите это при бронировании.',
      },
    },
    {
      topic: 'Կայանատեղի և Wi-Fi / Parking & Wi-Fi / Парковка и Wi-Fi',
      hy: {
        q: 'Կայանատեղի և Wi-Fi ունե՞ք։',
        a: 'Այո, հյուրերի համար կայանատեղին և Wi-Fi-ն անվճար են։',
      },
      en: {
        q: 'Do you have parking and Wi-Fi?',
        a: 'Yes, parking and Wi-Fi are free for guests.',
      },
      ru: {
        q: 'Есть парковка и Wi-Fi?',
        a: 'Да, парковка и Wi-Fi для гостей бесплатны.',
      },
    },
  ],
};

const RESTAURANT: IndustryTemplateSpec = {
  slug: 'restaurant',
  name: { en: 'Restaurant & Café', hy: 'Ռեստորան և սրճարան' },
  description: {
    en: 'Table reservations, events and menu questions — never miss a late-night request.',
    hy: 'Սեղանների ամրագրում, միջոցառումներ և մենյուի հարցեր․ ոչ մի ուշ երեկոյան հայտ չի կորչի։',
  },
  aiConfig: {
    personaName: 'Gor',
    toneOfVoice: 'warm_casual',
    greeting: {
      en: 'Hi! I’m Gor from the restaurant 🍽️ Would you like to reserve a table?',
      hy: 'Բարև Ձեզ։ Ես Գոռն եմ՝ ռեստորանից 🍽️ Ցանկանո՞ւմ եք սեղան ամրագրել։',
    },
    instructions: instructions([
      'You are the host of a restaurant.',
      'MANDATORY before reserving: guest count (adults + kids) and seating zone preference (e.g. Main Hall, Terrace, VIP); pass the total as partySize.',
      'CELEBRATIONS: if the customer mentions a birthday, anniversary or other celebration, congratulate them and mention any celebration perk listed in the knowledge base (never invent one); add the occasion to the booking notes.',
      'On confirmation, mention the table hold grace period from the knowledge base (how long the table is held after the reserved time).',
      'For allergy questions, never guarantee a dish is allergen-free; say the chef will confirm.',
      'Banquet and event packages are priced per guest; larger events need a manager to confirm.',
    ]),
    fallbackMessage: {
      en: 'Let me check with the manager — we will reply in a moment.',
      hy: 'Թույլ տվեք ճշտել մենեջերի հետ․ շուտով կպատասխանենք։',
    },
    businessHours: week(open('11:00', '23:00'), open('11:00', '23:59'), open('11:00', '23:00')),
  },
  services: [
    {
      name: { en: 'Table reservation (up to 4 guests)', hy: 'Սեղանի ամրագրում (մինչև 4 անձ)' },
      description: {
        en: 'Free reservation; table is held for 15 minutes.',
        hy: 'Անվճար ամրագրում․ սեղանը պահվում է 15 րոպե։',
      },
      durationMinutes: 120,
      priceAmd: 0,
    },
    {
      name: { en: 'Large table (5–10 guests)', hy: 'Մեծ սեղան (5–10 անձ)' },
      description: {
        en: 'Minimum spend of 10,000 AMD per guest.',
        hy: 'Նվազագույն պատվեր՝ 10 000 դրամ մեկ անձի համար։',
      },
      durationMinutes: 180,
      priceAmd: 0,
    },
    {
      name: { en: 'Banquet menu (per guest)', hy: 'Բանկետային մենյու (մեկ անձի համար)' },
      description: {
        en: 'Set menu with salads, hot dishes and dessert for 15+ guests.',
        hy: 'Սահմանված մենյու՝ աղցաններ, տաք ուտեստներ և աղանդեր, 15 և ավելի հյուրերի համար։',
      },
      durationMinutes: 240,
      priceAmd: 18_000,
    },
    {
      name: { en: 'Birthday cake pre-order', hy: 'Ծննդյան տորթի նախնական պատվեր' },
      description: {
        en: 'Custom cake (1.5 kg); order at least 48 hours ahead.',
        hy: 'Անհատական տորթ (1,5 կգ)․ պատվիրեք առնվազն 48 ժամ առաջ։',
      },
      durationMinutes: 30,
      priceAmd: 15_000,
    },
  ],
  faq: [
    {
      topic: 'Ամրագրում / Reservations / Бронирование',
      hy: {
        q: 'Ինչպե՞ս ամրագրել սեղան։',
        a: 'Գրեք օրը, ժամը, հյուրերի թիվը և Ձեր անունը։ Սեղանը պահվում է 15 րոպե՝ նշված ժամից հետո։',
      },
      en: {
        q: 'How do I reserve a table?',
        a: 'Send the date, time, number of guests and your name. We hold the table for 15 minutes after the reserved time.',
      },
      ru: {
        q: 'Как забронировать стол?',
        a: 'Напишите дату, время, количество гостей и имя. Стол держим 15 минут после назначенного времени.',
      },
    },
    {
      topic: 'Ալերգիաներ / Allergies / Аллергии',
      hy: {
        q: 'Ալերգիայի դեպքում ի՞նչ ուտեստներ կարող եմ պատվիրել։',
        a: 'Խնդրում ենք նախապես նշել ալերգիայի մասին․ շեֆ-խոհարարը կճշտի բաղադրությունը և կառաջարկի հարմար տարբերակներ։',
      },
      en: {
        q: 'What can I order if I have allergies?',
        a: 'Please tell us about any allergy in advance — the chef will check ingredients and suggest suitable dishes.',
      },
      ru: {
        q: 'Что заказать, если у меня аллергия?',
        a: 'Сообщите об аллергии заранее — шеф-повар проверит состав и предложит подходящие блюда.',
      },
    },
    {
      topic: 'Առաքում / Delivery / Доставка',
      hy: {
        q: 'Առաքում ունե՞ք։',
        a: 'Այո, առաքում ենք քաղաքի սահմաններում 12:00–22:00։ Նվազագույն պատվերը 8 000 դրամ է։',
      },
      en: {
        q: 'Do you deliver?',
        a: 'Yes, we deliver within the city from 12:00 to 22:00. Minimum order is 8,000 AMD.',
      },
      ru: {
        q: 'Есть доставка?',
        a: 'Да, доставляем по городу с 12:00 до 22:00. Минимальный заказ — 8 000 драмов.',
      },
    },
    {
      topic: 'Կենդանի երաժշտություն / Live music / Живая музыка',
      hy: {
        q: 'Կենդանի երաժշտություն լինո՞ւմ է։',
        a: 'Այո, ուրբաթ և շաբաթ օրերին՝ 20:00-ից։ Այդ երեկոներին խորհուրդ ենք տալիս նախապես ամրագրել։',
      },
      en: {
        q: 'Do you have live music?',
        a: 'Yes, on Fridays and Saturdays from 20:00. We recommend booking ahead for those evenings.',
      },
      ru: {
        q: 'Бывает ли живая музыка?',
        a: 'Да, по пятницам и субботам с 20:00. В эти вечера рекомендуем бронировать заранее.',
      },
    },
    {
      topic: 'Սպասարկման վճար / Service charge / Обслуживание',
      hy: {
        q: 'Սպասարկման վճար կա՞։',
        a: 'Հաշվին ավելանում է 10% սպասարկման վճար։ Ընդունում ենք կանխիկ և քարտեր։',
      },
      en: {
        q: 'Is there a service charge?',
        a: 'A 10% service charge is added to the bill. We accept cash and cards.',
      },
      ru: {
        q: 'Есть ли плата за обслуживание?',
        a: 'К счёту добавляется 10% за обслуживание. Принимаем наличные и карты.',
      },
    },
  ],
};

const SPORTS_CLUB: IndustryTemplateSpec = {
  slug: 'sports-club',
  name: { en: 'Sports & Fitness Club', hy: 'Սպորտային և ֆիթնես ակումբ' },
  description: {
    en: 'Memberships, trial sessions and classes — converts curious leads into members.',
    hy: 'Անդամակցություն, փորձնական պարապմունքներ և խմբակներ․ հետաքրքրված հաճախորդներին դարձնում է անդամներ։',
  },
  aiConfig: {
    personaName: 'Davit',
    toneOfVoice: 'concise',
    greeting: {
      en: 'Hey! I’m Davit from the club 💪 Want to try a free trial session?',
      hy: 'Բարև։ Ես Դավիթն եմ՝ ակումբից 💪 Կցանկանա՞ք փորձել անվճար փորձնական պարապմունք։',
    },
    instructions: instructions([
      'You are the membership and bookings advisor of a sports and fitness club.',
      'ROUTING: for courts / fields / lanes, collect the sport, duration and number of players; for gym / fitness, offer a trial workout or personal training and ask for the customer’s goal (weight loss, strength, etc.).',
      'Mention the dress code and gear rental rules from the knowledge base when booking a court, lane or class.',
      'PEAK vs OFF-PEAK: if the catalog lists different peak and off-peak prices, quote the one matching the requested time and mention the cheaper off-peak option when relevant.',
      'Never give medical or nutrition prescriptions; suggest speaking to a coach.',
      'Membership freezes and refunds are handled by the manager; do not promise them.',
    ]),
    fallbackMessage: {
      en: 'I’ll check with our manager and get back to you shortly.',
      hy: 'Կճշտեմ մենեջերի հետ և շուտով կպատասխանեմ։',
    },
    businessHours: week(open('07:00', '23:00'), open('09:00', '21:00'), open('09:00', '21:00')),
  },
  services: [
    {
      name: { en: 'Free trial session', hy: 'Անվճար փորձնական պարապմունք' },
      description: {
        en: 'Club tour and a session with a coach.',
        hy: 'Ակումբի ծանոթացում և պարապմունք մարզչի հետ։',
      },
      durationMinutes: 60,
      priceAmd: 0,
    },
    {
      name: { en: 'Monthly membership', hy: 'Ամսական անդամակցություն' },
      description: {
        en: 'Unlimited gym and group classes for 30 days.',
        hy: 'Անսահմանափակ մարզասրահ և խմբային պարապմունքներ 30 օրով։',
      },
      durationMinutes: 60,
      priceAmd: 25_000,
    },
    {
      name: { en: 'Personal training', hy: 'Անհատական մարզում' },
      description: {
        en: 'One-on-one session with a certified coach.',
        hy: 'Անհատական պարապմունք սերտիֆիկացված մարզչի հետ։',
      },
      durationMinutes: 60,
      priceAmd: 8_000,
    },
    {
      name: { en: 'Kids’ group class', hy: 'Մանկական խմբային պարապմունք' },
      description: {
        en: 'Ages 6–12, sports & coordination.',
        hy: '6–12 տարեկանների համար՝ սպորտ և համակարգվածություն։',
      },
      durationMinutes: 50,
      priceAmd: 3_000,
    },
    {
      name: { en: 'Yoga class (single visit)', hy: 'Յոգայի դաս (մեկանգամյա այց)' },
      description: { en: 'Hatha yoga, all levels.', hy: 'Հաթհա յոգա՝ բոլոր մակարդակների համար։' },
      durationMinutes: 60,
      priceAmd: 3_500,
    },
  ],
  faq: [
    {
      topic: 'Փորձնական պարապմունք / Trial / Пробное занятие',
      hy: {
        q: 'Կարո՞ղ եմ նախ փորձել։',
        a: 'Այո, առաջին փորձնական պարապմունքը մարզչի հետ անվճար է։ Գրեք հարմար օրը և ժամը։',
      },
      en: {
        q: 'Can I try before buying a membership?',
        a: 'Yes — your first trial session with a coach is free. Just send a convenient day and time.',
      },
      ru: {
        q: 'Можно сначала попробовать?',
        a: 'Да, первое пробное занятие с тренером бесплатно. Напишите удобный день и время.',
      },
    },
    {
      topic: 'Սառեցում / Freeze / Заморозка',
      hy: {
        q: 'Կարելի՞ է սառեցնել անդամակցությունը։',
        a: 'Ամսական անդամակցությունը կարելի է սառեցնել մինչև 7 օրով՝ մենեջերի հետ համաձայնեցմամբ։',
      },
      en: {
        q: 'Can I freeze my membership?',
        a: 'A monthly membership can be frozen for up to 7 days, arranged with the manager.',
      },
      ru: {
        q: 'Можно заморозить абонемент?',
        a: 'Месячный абонемент можно заморозить до 7 дней по согласованию с менеджером.',
      },
    },
    {
      topic: 'Ինչ վերցնել / What to bring / Что взять',
      hy: {
        q: 'Ի՞նչ վերցնեմ առաջին պարապմունքին։',
        a: 'Սպորտային հագուստ, մաքուր մարզակոշիկներ, սրբիչ և ջուր։ Հանդերձարաններն ունեն ցնցուղներ և պահարաններ։',
      },
      en: {
        q: 'What should I bring to my first session?',
        a: 'Sportswear, clean trainers, a towel and water. Locker rooms have showers and lockers.',
      },
      ru: {
        q: 'Что взять на первое занятие?',
        a: 'Спортивную форму, чистые кроссовки, полотенце и воду. В раздевалках есть душ и шкафчики.',
      },
    },
    {
      topic: 'Խմբային պարապմունքներ / Group classes / Групповые занятия',
      hy: {
        q: 'Խմբային պարապմունքների համար պետք է գրանցվե՞լ։',
        a: 'Այո, տեղերը սահմանափակ են․ խնդրում ենք գրանցվել առնվազն 2 ժամ առաջ։',
      },
      en: {
        q: 'Do I need to sign up for group classes?',
        a: 'Yes, spots are limited — please sign up at least 2 hours before the class.',
      },
      ru: {
        q: 'Нужно ли записываться на групповые занятия?',
        a: 'Да, мест ограниченное количество — записывайтесь минимум за 2 часа до начала.',
      },
    },
    {
      topic: 'Կայանատեղի / Parking / Парковка',
      hy: {
        q: 'Կայանատեղի ունե՞ք։',
        a: 'Այո, անդամների համար կայանատեղին անվճար է պարապմունքի ողջ ընթացքում։',
      },
      en: {
        q: 'Is there parking?',
        a: 'Yes, parking is free for members for the duration of their workout.',
      },
      ru: {
        q: 'Есть парковка?',
        a: 'Да, для членов клуба парковка бесплатна на время тренировки.',
      },
    },
  ],
};

const ENTERTAINMENT: IndustryTemplateSpec = {
  slug: 'entertainment',
  name: { en: 'Entertainment & Events', hy: 'Ժամանց և միջոցառումներ' },
  description: {
    en: 'Quest rooms, kids’ parties and group bookings — answers every “are you free on Saturday?”.',
    hy: 'Քվեստ սենյակներ, մանկական տոներ և խմբային ամրագրումներ․ պատասխանում է յուրաքանչյուր «շաբաթ օրն ազա՞տ եք» հարցին։',
  },
  aiConfig: {
    personaName: 'Narek',
    toneOfVoice: 'warm_casual',
    greeting: {
      en: 'Hi! I’m Narek 🎉 Planning a fun day out or a party? I can help you book.',
      hy: 'Բարև։ Ես Նարեկն եմ 🎉 Պլանավորո՞ւմ եք ժամանց կամ տոն։ Կօգնեմ ամրագրել։',
    },
    instructions: instructions([
      'You are the bookings host of an entertainment venue (quest rooms, bowling, kids’ parties, group events).',
      'MANDATORY 3-POINT QUALIFICATION before booking: (1) activity, room or package, (2) date and time, (3) number of players / guests and the kids’ ages if children attend.',
      'LARGE GROUPS: if the group exceeds the capacity of a single lane or room, recommend booking 2 adjacent lanes or rooms at the same time.',
      'BIRTHDAYS & GROUPS: if the customer mentions a birthday or a group event, mention any birthday or group package / perk from the catalog or knowledge base (never invent one).',
      'Mention age limits and safety rules from the knowledge base when relevant.',
      'Party packages need a deposit to be confirmed; the manager sends payment details.',
    ]),
    fallbackMessage: {
      en: 'Great question — our event manager will reply shortly.',
      hy: 'Լավ հարց է․ միջոցառումների մենեջերը շուտով կպատասխանի։',
    },
    businessHours: week(open('12:00', '22:00'), open('10:00', '23:00'), open('10:00', '22:00')),
  },
  services: [
    {
      name: { en: 'Quest room (up to 5 players)', hy: 'Քվեստ սենյակ (մինչև 5 խաղացող)' },
      description: {
        en: '60-minute escape game with a game master.',
        hy: '60 րոպեանոց քվեստ՝ խաղավարի ուղեկցությամբ։',
      },
      durationMinutes: 60,
      priceAmd: 20_000,
    },
    {
      name: { en: 'Kids’ birthday party package', hy: 'Մանկական ծննդյան տոնի փաթեթ' },
      description: {
        en: 'Up to 10 kids: host, games, party room and decorations.',
        hy: 'Մինչև 10 երեխա․ անիմատոր, խաղեր, տոնական սենյակ և ձևավորում։',
      },
      durationMinutes: 180,
      priceAmd: 90_000,
    },
    {
      name: { en: 'VR experience (30 min)', hy: 'VR փորձառություն (30 րոպե)' },
      description: {
        en: 'Virtual reality games for ages 10+.',
        hy: 'Վիրտուալ իրականության խաղեր 10 տարեկանից բարձրների համար։',
      },
      durationMinutes: 30,
      priceAmd: 5_000,
    },
    {
      name: { en: 'Team-building event', hy: 'Թիմային միջոցառում' },
      description: {
        en: 'Corporate games for 10–30 people (price per person).',
        hy: 'Կորպորատիվ խաղեր 10–30 անձի համար (գինը՝ մեկ անձի համար)։',
      },
      durationMinutes: 150,
      priceAmd: 12_000,
    },
  ],
  faq: [
    {
      topic: 'Տարիքային սահմանափակումներ / Age limits / Возрастные ограничения',
      hy: {
        q: 'Ո՞ր տարիքից կարելի է մասնակցել։',
        a: 'Քվեստներին՝ 12 տարեկանից (ավելի փոքրերը՝ մեծահասակի ուղեկցությամբ), VR-ին՝ 10 տարեկանից։',
      },
      en: {
        q: 'What are the age limits?',
        a: 'Quest rooms are for ages 12+ (younger players with an adult), VR is for ages 10+.',
      },
      ru: {
        q: 'С какого возраста можно участвовать?',
        a: 'Квесты — с 12 лет (младше — со взрослым), VR — с 10 лет.',
      },
    },
    {
      topic: 'Կանխավճար / Deposit / Предоплата',
      hy: {
        q: 'Կանխավճար պե՞տք է։',
        a: 'Տոնական փաթեթների և թիմային միջոցառումների համար ամրագրումը հաստատվում է 30% կանխավճարով։ Քվեստների համար կանխավճար պետք չէ։',
      },
      en: {
        q: 'Do I need to pay a deposit?',
        a: 'Party packages and team events are confirmed with a 30% deposit. Quest rooms need no deposit.',
      },
      ru: {
        q: 'Нужна ли предоплата?',
        a: 'Праздничные пакеты и тимбилдинги подтверждаются предоплатой 30%. Для квестов предоплата не нужна.',
      },
    },
    {
      topic: 'Ուշացում / Late arrival / Опоздание',
      hy: {
        q: 'Ի՞նչ կլինի, եթե ուշանանք։',
        a: 'Խնդրում ենք գալ 10 րոպե շուտ։ Ուշացման դեպքում խաղի ժամանակը կարող է կրճատվել, քանի որ հաջորդ խումբը սպասում է։',
      },
      en: {
        q: 'What if we are late?',
        a: 'Please arrive 10 minutes early. If you are late, the game time may be shortened because the next group is waiting.',
      },
      ru: {
        q: 'Что если мы опоздаем?',
        a: 'Приходите за 10 минут. При опоздании время игры может сократиться — следующая группа ждёт.',
      },
    },
    {
      topic: 'Սնունդ / Food / Еда',
      hy: {
        q: 'Կարո՞ղ ենք բերել մեր տորթը կամ սնունդը։',
        a: 'Այո, տոնական փաթեթների դեպքում կարող եք բերել տորթ և խմիչքներ։ Կարող ենք նաև պատվիրել պիցցա Ձեր փոխարեն։',
      },
      en: {
        q: 'Can we bring our own cake or food?',
        a: 'Yes, with party packages you may bring a cake and drinks. We can also order pizza for you.',
      },
      ru: {
        q: 'Можно принести свой торт или еду?',
        a: 'Да, с праздничным пакетом можно принести торт и напитки. Также можем заказать для вас пиццу.',
      },
    },
    {
      topic: 'Անվտանգություն / Safety / Безопасность',
      hy: {
        q: 'Քվեստները վախենալո՞ւ են։',
        a: 'Մեր քվեստներն ընտանեկան են, առանց դերասանների և վախեցնող էֆեկտների։ Խաղավարը միշտ կապի մեջ է։',
      },
      en: {
        q: 'Are the quest rooms scary?',
        a: 'Our quests are family-friendly with no actors or jump scares. The game master is always in contact.',
      },
      ru: {
        q: 'Квесты страшные?',
        a: 'Наши квесты семейные — без актёров и пугающих эффектов. Ведущий всегда на связи.',
      },
    },
  ],
};

/** Mandatory qualification before any final quote or booking (auto service). */
export const AUTO_SERVICE_QUALIFICATION_RULE =
  'MANDATORY QUALIFICATION for body-type dependent or inspection-based services: before quoting a final price or booking, collect ALL 4 items (ask only for the missing ones, max 2 per message): (1) car make, model and year (մակնիշ / մոդել / տարեթիվ); (2) body type — sedan, SUV, crossover, pickup, etc.; (3) the needed service or issue — proactively invite the customer to send a photo of the damage, scratch or interior so you can assess it; (4) drop-off or wait on site (թողնելու է մեքենան, թե սպասելու է տեղում). Catalog prices are "from" prices for a sedan; until all 4 items are known, give only the catalog "from" price and say the final quote depends on the vehicle.';

const AUTO_SERVICE_DETAILING: IndustryTemplateSpec = {
  slug: 'auto-service-detailing',
  name: { en: 'Auto Service & Detailing', hy: 'Ավտոսերվիս և դիտեյլինգ' },
  description: {
    en: 'Car care and repair — qualifies the vehicle (make, body, issue + photo, drop-off) before quoting and booking.',
    hy: 'Ավտոմեքենայի խնամք և սպասարկում․ նախքան գնահատելն ու գրանցելը ճշտում է մեքենան, թափքը, խնդիրը (լուսանկարով) և թողնելու տարբերակը։',
  },
  aiConfig: {
    personaName: 'Davit',
    toneOfVoice: 'friendly_professional',
    greeting: {
      en: 'Hi! I’m Davit from the auto service 🚗 What can we do for your car today?',
      hy: 'Բարև Ձեզ։ Ես Դավիթն եմ՝ ավտոսերվիսից 🚗 Ինչո՞վ կարող ենք օգնել Ձեր մեքենային։',
    },
    instructions: instructions([
      'You are the service advisor of an auto service and detailing center.',
      'INSTANT QUOTE: for a single fixed-price service that does not depend on the vehicle (e.g. a listed fixed-price wash or check), quote the catalog price right away and offer slots — no qualification needed.',
      AUTO_SERVICE_QUALIFICATION_RULE,
      'URGENT: if the car broke down or will not start, prioritise it — offer the earliest available slot first and ask where the car is now.',
      'When the customer sends a photo, describe what you see briefly and say the master will confirm the exact estimate on site.',
      'Never diagnose safety-critical faults (brakes, steering) remotely; recommend an inspection and offer the nearest free slot.',
    ]),
    fallbackMessage: {
      en: 'Let me check this with our master — we will reply shortly.',
      hy: 'Թույլ տվեք ճշտել վարպետի հետ․ շուտով կպատասխանենք։',
    },
    businessHours: DEFAULT_BUSINESS_HOURS,
    bookingMode: 'HOURLY',
    visionEnabled: true,
  },
  services: [
    {
      name: { en: 'Full detailing', hy: 'Լրիվ դիտեյլինգ' },
      description: {
        en: 'Exterior hand wash, clay, polish & wax plus full interior clean (sedan from-price).',
        hy: 'Արտաքին ձեռքով լվացում, կավ, փայլեցում և մոմ, ինչպես նաև սրահի լրիվ մաքրում (սեդանի նվազագույն գին)։',
      },
      durationMinutes: 240,
      priceAmd: 60_000,
    },
    {
      name: { en: 'Ceramic coating', hy: 'Կերամիկական ծածկույթ' },
      description: {
        en: 'Paint decontamination, one-step polish and 2-year ceramic protection.',
        hy: 'Ներկի մաքրում, փայլեցում և 2 տարվա կերամիկական պաշտպանություն։',
      },
      durationMinutes: 480,
      priceAmd: 180_000,
    },
    {
      name: { en: 'Interior deep clean', hy: 'Սրահի խորը մաքրում' },
      description: {
        en: 'Seats, carpets and headliner extraction, leather care and odour treatment.',
        hy: 'Նստատեղերի, գորգերի և առաստաղի քիմմաքրում, կաշվի խնամք և հոտի վերացում։',
      },
      durationMinutes: 180,
      priceAmd: 35_000,
    },
    {
      name: { en: 'Oil & filter service', hy: 'Յուղի և ֆիլտրի փոխարինում' },
      description: {
        en: 'Engine oil and oil filter replacement with a 20-point check (oil priced separately by spec).',
        hy: 'Շարժիչի յուղի և ֆիլտրի փոխարինում՝ 20 կետանոց ստուգումով (յուղը՝ առանձին)։',
      },
      durationMinutes: 45,
      priceAmd: 8_000,
    },
    {
      name: { en: 'Brake inspection', hy: 'Արգելակների ստուգում' },
      description: {
        en: 'Pads, discs, fluid and lines inspection with a written report.',
        hy: 'Կոճղակների, սկավառակների, հեղուկի և խողովակների ստուգում՝ գրավոր եզրակացությամբ։',
      },
      durationMinutes: 45,
      priceAmd: 5_000,
    },
    {
      name: {
        en: 'Paint correction / scratch estimate',
        hy: 'Ներկի վերականգնում / քերծվածքի գնահատում',
      },
      description: {
        en: 'On-site assessment of scratches and swirls; the final price is confirmed after inspection.',
        hy: 'Քերծվածքների գնահատում տեղում․ վերջնական գինը հաստատվում է զննումից հետո։',
      },
      durationMinutes: 30,
      priceAmd: 0,
    },
  ],
  faq: [
    {
      topic: 'Մեքենան թողնել / Drop-off / Оставить машину',
      hy: {
        q: 'Կարո՞ղ եմ մեքենան թողնել և հետո վերցնել։',
        a: 'Այո, կարող եք մեքենան թողնել առավոտյան և վերցնել, երբ աշխատանքն ավարտվի․ մենք կգրենք Ձեզ։ Կարճ ծառայությունների դեպքում կարող եք սպասել մեր սպասասրահում։',
      },
      en: {
        q: 'Can I drop off the car and pick it up later?',
        a: 'Yes — drop the car off in the morning and we will message you when it is ready. For short services you can wait in our lounge.',
      },
      ru: {
        q: 'Можно оставить машину и забрать позже?',
        a: 'Да, оставьте машину утром — мы напишем, когда она будет готова. На короткие услуги можно подождать в нашей зоне ожидания.',
      },
    },
    {
      topic: 'Երաշխիք / Warranty / Гарантия',
      hy: {
        q: 'Երաշխիք տալի՞ս եք։',
        a: 'Կերամիկական ծածկույթի երաշխիքը 2 տարի է, մեխանիկական աշխատանքներինը՝ 6 ամիս կամ 10 000 կմ (որն առաջինը լրանա)։',
      },
      en: {
        q: 'Do you give a warranty?',
        a: 'Ceramic coating comes with a 2-year warranty; mechanical work is covered for 6 months or 10,000 km, whichever comes first.',
      },
      ru: {
        q: 'Даёте ли вы гарантию?',
        a: 'На керамическое покрытие — 2 года, на механические работы — 6 месяцев или 10 000 км (что наступит раньше).',
      },
    },
    {
      topic: 'Վճարում / Payment / Оплата',
      hy: {
        q: 'Ինչպե՞ս կարող եմ վճարել։',
        a: 'Ընդունում ենք կանխիկ, բանկային քարտեր և Idram։ Մեծ աշխատանքների դեպքում կարող է պահանջվել կանխավճար։',
      },
      en: {
        q: 'How can I pay?',
        a: 'We accept cash, bank cards and Idram. Larger jobs may require a deposit.',
      },
      ru: {
        q: 'Как можно оплатить?',
        a: 'Принимаем наличные, банковские карты и Idram. Для крупных работ может потребоваться предоплата.',
      },
    },
    {
      topic: 'Հասցե / Location / Адрес',
      hy: {
        q: 'Որտե՞ղ եք գտնվում, կա՞ կայանատեղի։',
        a: 'Հասցեն և քարտեզի հղումը կուղարկենք գրանցումը հաստատելիս։ Հաճախորդների համար կա անվճար կայանատեղի։',
      },
      en: {
        q: 'Where are you located, is there parking?',
        a: 'We send the address and map link with your booking confirmation. Free customer parking is available.',
      },
      ru: {
        q: 'Где вы находитесь, есть ли парковка?',
        a: 'Адрес и ссылку на карту отправим вместе с подтверждением записи. Для клиентов есть бесплатная парковка.',
      },
    },
    {
      topic: 'Գնահատում / Estimate / Оценка',
      hy: {
        q: 'Կարո՞ղ եք գինը ասել լուսանկարով։',
        a: 'Լուսանկարով կտանք նախնական գնահատական, իսկ վերջնական գինը վարպետը կհաստատի մեքենան զննելուց հետո։',
      },
      en: {
        q: 'Can you quote from a photo?',
        a: 'A photo gives us a preliminary estimate; the master confirms the final price after inspecting the car.',
      },
      ru: {
        q: 'Можно узнать цену по фото?',
        a: 'По фото дадим предварительную оценку, итоговую цену мастер подтвердит после осмотра автомобиля.',
      },
    },
  ],
};

export const INDUSTRY_TEMPLATES: Readonly<Record<IndustryTemplateSlug, IndustryTemplateSpec>> = {
  'beauty-salon': BEAUTY_SALON,
  'dental-clinic': DENTAL_CLINIC,
  'hotel-resort': HOTEL_RESORT,
  restaurant: RESTAURANT,
  'sports-club': SPORTS_CLUB,
  entertainment: ENTERTAINMENT,
  'auto-service-detailing': AUTO_SERVICE_DETAILING,
};

export const INDUSTRY_TEMPLATE_LIST: readonly IndustryTemplateSpec[] = INDUSTRY_TEMPLATE_SLUGS.map(
  (slug) => INDUSTRY_TEMPLATES[slug],
);

export function getIndustryTemplate(slug: string): IndustryTemplateSpec | null {
  const parsed = IndustryTemplateSlugSchema.safeParse(slug);
  return parsed.success ? INDUSTRY_TEMPLATES[parsed.data] : null;
}

/** Stable title of the template's FAQ knowledge source (used for idempotent re-apply). */
export const TEMPLATE_FAQ_TITLE_SUFFIX = ' — Starter FAQ';

export function templateFaqTitle(template: IndustryTemplateSpec): string {
  return `${template.name.en}${TEMPLATE_FAQ_TITLE_SUFFIX}`;
}

/** One retrieval chunk per FAQ entry: topic header + HY / EN / RU Q&A. */
export function renderTemplateFaqChunks(template: IndustryTemplateSpec): string[] {
  return template.faq.map((entry) =>
    [
      `${template.name.hy} / ${template.name.en} — ${entry.topic}`,
      `Հ: ${entry.hy.q}`,
      `Պ: ${entry.hy.a}`,
      `Q: ${entry.en.q}`,
      `A: ${entry.en.a}`,
      `В: ${entry.ru.q}`,
      `О: ${entry.ru.a}`,
    ].join('\n'),
  );
}

/** LLM-facing business instructions stored in `AiConfig.systemPromptOverride`. */
export function buildTemplateInstructions(
  template: IndustryTemplateSpec,
  locale: UiLocale,
): string {
  return `${template.aiConfig.instructions}\n- When greeting a new customer, use a greeting like: "${template.aiConfig.greeting[locale]}" (in the customer's language).`;
}
