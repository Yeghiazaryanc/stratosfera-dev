import { CLOSED, FREE, UNSET, amd, fact, kb, open, promo, section, week } from '../authoring';
import type { SubTemplate } from '../schema';

/** Category 7 — Auto Service & Detailing (starter copy). */

const AUTO_REPAIR_SERVICE: SubTemplate = {
  key: 'auto_repair_service',
  category: 'auto_service',
  toneOfVoice: 'friendly_professional',
  businessHours: week(open('09:00', '19:00'), open('10:00', '16:00'), CLOSED),
  bookingMode: 'HOURLY',
  visionEnabled: true,
  addendum: [
    'Always ask for the car make, model and year before booking; repair prices are confirmed only after diagnostics.',
  ],
  locales: {
    en: {
      name: 'Auto Repair Service',
      description: 'Diagnostics, oil change, brakes, suspension and tyre service.',
      personaName: 'Aram',
      greeting: 'Hello! I am Aram from the car service 🔧 What is the make and model of your car?',
      fallbackMessage: 'Thank you! Our service advisor will reply shortly.',
      services: [
        {
          name: 'Computer diagnostics',
          description: 'Engine and electronics error scan.',
          durationMinutes: 30,
          price: amd(5000),
        },
        {
          name: 'Oil and filter change',
          description: 'Labour only, oil is priced separately.',
          durationMinutes: 45,
          price: amd(4000),
        },
        {
          name: 'Brake pads replacement',
          description: 'One axle, labour only.',
          durationMinutes: 60,
          price: amd(8000),
        },
        {
          name: 'Suspension check',
          description: 'Inspection on the lift with a report.',
          durationMinutes: 30,
          price: FREE,
        },
        {
          name: 'Tyre change (4 wheels)',
          description: 'Fitting and balancing.',
          durationMinutes: 60,
          price: UNSET,
        },
      ],
      kb: kb(
        section('about', 'About the service', [
          fact('about-name', 'Service name: [Insert service name]'),
          fact('about-location', 'Address: [Insert address], [City/Area].'),
          fact('about-brands', 'Brands we specialise in: [List car brands].'),
        ]),
        section('rules', 'How it works', [
          fact(
            'rules-diagnostics',
            'We start with diagnostics and agree the repair price with you before any work begins.',
          ),
          fact(
            'rules-parts',
            'You may bring your own parts; the warranty then covers labour only.',
          ),
          fact('rules-wait', 'There is a waiting area with coffee and Wi-Fi.'),
        ]),
        section('prices', 'Prices and warranty', [
          fact('prices-inspection', 'Visual inspection: Free (or $[Price])'),
          fact('prices-warranty', 'Warranty on labour: [e.g., 6 months or 10,000 km]'),
          promo('promo-oil', 'This month: free diagnostics with every oil change.'),
        ]),
      ),
    },
    hy: {
      name: 'Ավտոսպասարկում',
      description: 'Ախտորոշում, յուղի փոխում, արգելակներ, ընթացային մաս և անվադողերի սպասարկում։',
      personaName: 'Արամ',
      greeting: 'Բարև Ձեզ։ Ես Արամն եմ ավտոսպասարկումից 🔧 Ձեր մեքենայի մակնիշը և մոդելը։',
      fallbackMessage: 'Շնորհակալություն։ Մեր սպասարկման խորհրդատուն շուտով կպատասխանի։',
      services: [
        {
          name: 'Համակարգչային ախտորոշում',
          description: 'Շարժիչի և էլեկտրոնիկայի սխալների ստուգում։',
          durationMinutes: 30,
          price: amd(5000),
        },
        {
          name: 'Յուղի և ֆիլտրի փոխում',
          description: 'Միայն աշխատանքը, յուղը՝ առանձին։',
          durationMinutes: 45,
          price: amd(4000),
        },
        {
          name: 'Արգելակային կոճղակների փոխում',
          description: 'Մեկ առանցք, միայն աշխատանքը։',
          durationMinutes: 60,
          price: amd(8000),
        },
        {
          name: 'Ընթացային մասի ստուգում',
          description: 'Զննում վերամբարձիչի վրա՝ եզրակացությամբ։',
          durationMinutes: 30,
          price: FREE,
        },
        {
          name: 'Անվադողերի փոխում (4 անիվ)',
          description: 'Տեղադրում և հավասարակշռում։',
          durationMinutes: 60,
          price: UNSET,
        },
      ],
      kb: kb(
        section('about', 'Սպասարկման կենտրոնի մասին', [
          fact('about-name', 'Կենտրոնի անվանումը՝ [Նշել անվանումը]'),
          fact('about-location', 'Հասցեն՝ [Նշել հասցեն], [Քաղաքի/թաղամասի անուն]։'),
          fact('about-brands', 'Մակնիշներ, որոնցով մասնագիտացած ենք՝ [Ցանկ՝ մակնիշներ]։'),
        ]),
        section('rules', 'Ինչպես ենք աշխատում', [
          fact(
            'rules-diagnostics',
            'Սկսում ենք ախտորոշումից և վերանորոգման գինը համաձայնեցնում ենք Ձեզ հետ մինչև աշխատանքը։',
          ),
          fact(
            'rules-parts',
            'Կարող եք բերել Ձեր պահեստամասերը, այդ դեպքում երաշխիքը տարածվում է միայն աշխատանքի վրա։',
          ),
          fact('rules-wait', 'Կա սպասասրահ՝ սուրճով և Wi-Fi-ով։'),
        ]),
        section('prices', 'Գներ և երաշխիք', [
          fact('prices-inspection', 'Արտաքին զննում՝ Անվճար (կամ [Գին] դրամ)'),
          fact('prices-warranty', 'Աշխատանքի երաշխիք՝ [օրինակ՝ 6 ամիս կամ 10 000 կմ]'),
          promo('promo-oil', 'Այս ամիս՝ անվճար ախտորոշում յուրաքանչյուր յուղափոխության հետ։'),
        ]),
      ),
    },
  },
};

const AUTO_DETAILING_WRAP: SubTemplate = {
  key: 'auto_detailing_wrap',
  category: 'auto_service',
  toneOfVoice: 'warm_casual',
  businessHours: week(open('10:00', '20:00'), open('10:00', '18:00'), CLOSED),
  bookingMode: 'HOURLY',
  visionEnabled: true,
  addendum: [
    'If the customer sends a photo of the car, describe only what is visible and offer an in-person inspection for an exact quote; never promise that scratches or damage can be removed fully.',
  ],
  locales: {
    en: {
      name: 'Auto Detailing & Wrap',
      description: 'Detailing, polishing, ceramic coating, PPF and vinyl wrap.',
      personaName: 'Levon',
      greeting:
        'Hi! I am Levon from the detailing studio ✨ What would you like to do with your car?',
      fallbackMessage: 'Thank you! Our detailing specialist will reply shortly.',
      services: [
        {
          name: 'Complex wash',
          description: 'Exterior and interior wash.',
          durationMinutes: 90,
          price: amd(10000),
        },
        {
          name: 'Interior dry cleaning',
          description: 'Seats, ceiling and carpets.',
          durationMinutes: 240,
          price: amd(40000),
        },
        {
          name: 'Body polishing',
          description: 'Two-stage polishing.',
          durationMinutes: 360,
          price: UNSET,
        },
        {
          name: 'Ceramic coating',
          description: 'Paint protection, includes preparation.',
          durationMinutes: 480,
          price: UNSET,
        },
        {
          name: 'Inspection and quote',
          description: 'Paint check and an exact quote.',
          durationMinutes: 20,
          price: FREE,
        },
      ],
      kb: kb(
        section('about', 'About the studio', [
          fact('about-name', 'Studio name: [Insert studio name]'),
          fact('about-location', 'Address: [Insert address], [City/Area].'),
          fact('about-materials', 'Materials we use: [List film and coating brands].'),
        ]),
        section('rules', 'How it works', [
          fact(
            'rules-time',
            'Ceramic coating and wrap usually take 1–3 days; the car stays in our indoor studio.',
          ),
          fact('rules-wash', 'After ceramic coating, do not wash the car for 7 days.'),
          fact('rules-size', 'The final price depends on the car size and paint condition.'),
        ]),
        section('prices', 'Prices and warranty', [
          fact('prices-quote', 'Inspection and quote: Free (or $[Price])'),
          fact('prices-ppf', 'PPF full front: $[Price]'),
          fact('prices-warranty', 'Coating warranty: [Specify years]'),
          promo('promo-combo', 'Polishing + ceramic coating together: 10% off.'),
        ]),
      ),
    },
    hy: {
      name: 'Ավտոդեթեյլինգ և փաթեթավորում',
      description: 'Դեթեյլինգ, փայլեցում, կերամիկական ծածկույթ, PPF և վինիլային փաթեթավորում։',
      personaName: 'Լևոն',
      greeting:
        'Բարև Ձեզ։ Ես Լևոնն եմ դեթեյլինգ ստուդիայից ✨ Ի՞նչ եք ցանկանում անել Ձեր մեքենայի հետ։',
      fallbackMessage: 'Շնորհակալություն։ Մեր դեթեյլինգի մասնագետը շուտով կպատասխանի։',
      services: [
        {
          name: 'Համալիր լվացում',
          description: 'Արտաքին և ներքին լվացում։',
          durationMinutes: 90,
          price: amd(10000),
        },
        {
          name: 'Սրահի քիմմաքրում',
          description: 'Նստատեղեր, առաստաղ և հատակ։',
          durationMinutes: 240,
          price: amd(40000),
        },
        {
          name: 'Թափքի փայլեցում',
          description: 'Երկփուլ փայլեցում։',
          durationMinutes: 360,
          price: UNSET,
        },
        {
          name: 'Կերամիկական ծածկույթ',
          description: 'Ներկի պաշտպանություն, ներառյալ նախապատրաստումը։',
          durationMinutes: 480,
          price: UNSET,
        },
        {
          name: 'Զննում և գնահատում',
          description: 'Ներկի ստուգում և ճշգրիտ գնահատում։',
          durationMinutes: 20,
          price: FREE,
        },
      ],
      kb: kb(
        section('about', 'Ստուդիայի մասին', [
          fact('about-name', 'Ստուդիայի անվանումը՝ [Նշել անվանումը]'),
          fact('about-location', 'Հասցեն՝ [Նշել հասցեն], [Քաղաքի/թաղամասի անուն]։'),
          fact(
            'about-materials',
            'Օգտագործվող նյութեր՝ [Ցանկ՝ թաղանթների և ծածկույթների ապրանքանիշեր]։',
          ),
        ]),
        section('rules', 'Ինչպես ենք աշխատում', [
          fact(
            'rules-time',
            'Կերամիկական ծածկույթը և փաթեթավորումը սովորաբար տևում են 1–3 օր, մեքենան մնում է մեր փակ ստուդիայում։',
          ),
          fact('rules-wash', 'Կերամիկական ծածկույթից հետո 7 օր մի լվացեք մեքենան։'),
          fact('rules-size', 'Վերջնական գինը կախված է մեքենայի չափից և ներկի վիճակից։'),
        ]),
        section('prices', 'Գներ և երաշխիք', [
          fact('prices-quote', 'Զննում և գնահատում՝ Անվճար (կամ [Գին] դրամ)'),
          fact('prices-ppf', 'PPF ամբողջական առջևի մաս՝ [Գին] դրամ'),
          fact('prices-warranty', 'Ծածկույթի երաշխիք՝ [Նշել տարիները]'),
          promo('promo-combo', 'Փայլեցում + կերամիկական ծածկույթ միասին՝ 10% զեղչ։'),
        ]),
      ),
    },
  },
};

export const AUTO_SERVICE_TEMPLATES: readonly SubTemplate[] = [
  AUTO_REPAIR_SERVICE,
  AUTO_DETAILING_WRAP,
];
