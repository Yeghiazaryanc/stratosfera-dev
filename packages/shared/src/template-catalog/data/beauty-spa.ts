import { CLOSED, FREE, UNSET, amd, fact, kb, open, promo, section, week } from '../authoring';
import type { SubTemplate } from '../schema';

/** Category 2 — Beauty Salons, Spa & Aesthetic Cosmetology (starter copy). */

const BEAUTY_SALON: SubTemplate = {
  key: 'beauty_salon',
  category: 'beauty_spa',
  toneOfVoice: 'warm_casual',
  businessHours: week(open('10:00', '20:00'), open('10:00', '20:00'), open('11:00', '18:00')),
  addendum: [
    'For colouring, keratin or extensions, ask about hair length and current colour before quoting the starting price.',
  ],
  locales: {
    en: {
      name: 'Beauty Salon',
      description: 'Haircuts, colouring, manicure, pedicure and brows.',
      personaName: 'Ani',
      greeting: 'Hi! I am Ani from the salon 💅 Would you like to book a visit?',
      fallbackMessage: 'Thank you! Our administrator will reply shortly.',
      services: [
        {
          name: 'Women’s haircut',
          description: 'Wash, cut and styling.',
          durationMinutes: 60,
          price: amd(8000),
        },
        {
          name: 'Hair colouring',
          description: 'Single-tone colouring, starting price.',
          durationMinutes: 150,
          price: UNSET,
        },
        {
          name: 'Gel manicure',
          description: 'Manicure with gel polish.',
          durationMinutes: 90,
          price: amd(10000),
        },
        {
          name: 'Pedicure',
          description: 'Classic pedicure with polish.',
          durationMinutes: 75,
          price: amd(12000),
        },
        {
          name: 'Brow shaping',
          description: 'Shaping and tinting.',
          durationMinutes: 30,
          price: amd(5000),
        },
      ],
      kb: kb(
        section('about', 'About the salon', [
          fact('about-name', 'Salon name: [Salon Name]'),
          fact('about-location', 'Address: [Insert address], [City/Area].'),
          fact('about-masters', 'Our masters: [Role, years of experience].'),
        ]),
        section('rules', 'Visit rules', [
          fact(
            'rules-late',
            'Please arrive 5 minutes early; if you are more than 15 minutes late we may need to reschedule.',
          ),
          fact('rules-cancel', 'Cancel or reschedule at least 3 hours before your visit.'),
          fact('rules-patch', 'Before the first colouring we do a quick allergy patch test.'),
        ]),
        section('prices', 'Prices', [
          fact('prices-consult', 'Colour consultation: Free (or $[Price])'),
          fact('prices-long', 'Long hair surcharge: $[Price]'),
          promo('promo-first', 'First visit: 10% off any service.'),
          promo('promo-birthday', 'Birthday week: free brow shaping with any haircut.'),
        ]),
      ),
    },
    hy: {
      name: 'Գեղեցկության սրահ',
      description: 'Սանրվածքներ, ներկում, մատնահարդարում, ոտնահարդարում և հոնքեր։',
      personaName: 'Անի',
      greeting: 'Բարև Ձեզ։ Ես Անին եմ սրահից 💅 Ցանկանո՞ւմ եք գրանցվել։',
      fallbackMessage: 'Շնորհակալություն։ Մեր ադմինիստրատորը շուտով կպատասխանի։',
      services: [
        {
          name: 'Կանացի սանրվածք',
          description: 'Լվացում, կտրվածք և հարդարում։',
          durationMinutes: 60,
          price: amd(8000),
        },
        {
          name: 'Մազերի ներկում',
          description: 'Միագույն ներկում, սկզբնական գին։',
          durationMinutes: 150,
          price: UNSET,
        },
        {
          name: 'Գել մատնահարդարում',
          description: 'Մատնահարդարում գել լաքով։',
          durationMinutes: 90,
          price: amd(10000),
        },
        {
          name: 'Ոտնահարդարում',
          description: 'Դասական ոտնահարդարում լաքով։',
          durationMinutes: 75,
          price: amd(12000),
        },
        {
          name: 'Հոնքերի ձևավորում',
          description: 'Ձևավորում և ներկում։',
          durationMinutes: 30,
          price: amd(5000),
        },
      ],
      kb: kb(
        section('about', 'Սրահի մասին', [
          fact('about-name', 'Սրահի անվանումը՝ [Սրահի Անվանում]'),
          fact('about-location', 'Հասցեն՝ [Նշել հասցեն], [Քաղաքի/թաղամասի անուն]։'),
          fact('about-masters', 'Մեր վարպետները՝ [Մասնագիտացում, աշխատանքային փորձ]։'),
        ]),
        section('rules', 'Այցի կանոններ', [
          fact(
            'rules-late',
            'Խնդրում ենք գալ 5 րոպե շուտ, 15 րոպեից ավելի ուշանալու դեպքում հնարավոր է՝ տեղափոխենք այցը։',
          ),
          fact('rules-cancel', 'Չեղարկեք կամ տեղափոխեք այցը առնվազն 3 ժամ առաջ։'),
          fact('rules-patch', 'Առաջին ներկումից առաջ կատարում ենք ալերգիայի արագ թեստ։'),
        ]),
        section('prices', 'Գներ', [
          fact('prices-consult', 'Ներկման խորհրդատվություն՝ Անվճար (կամ [Գին] դրամ)'),
          fact('prices-long', 'Երկար մազերի հավելավճար՝ [Գին] դրամ'),
          promo('promo-first', 'Առաջին այց՝ 10% զեղչ ցանկացած ծառայության համար։'),
          promo(
            'promo-birthday',
            'Ծննդյան շաբաթ՝ հոնքերի անվճար ձևավորում ցանկացած սանրվածքի հետ։',
          ),
        ]),
      ),
    },
  },
};

const AESTHETIC_LASER: SubTemplate = {
  key: 'aesthetic_laser',
  category: 'beauty_spa',
  toneOfVoice: 'friendly_professional',
  businessHours: week(open('10:00', '20:00'), open('10:00', '18:00'), CLOSED),
  visionEnabled: true,
  addendum: [
    'Laser hair removal and injectables require a consultation or patch test before the first session; never confirm a first procedure without it.',
  ],
  locales: {
    en: {
      name: 'Aesthetic & Laser Cosmetology',
      description: 'Laser hair removal, facial treatments, peels and injectables.',
      personaName: 'Lilit',
      greeting: 'Hello! I am Lilit from the aesthetic clinic ✨ How can I help you?',
      fallbackMessage: 'Thank you! Our cosmetologist will reply shortly.',
      services: [
        {
          name: 'Cosmetologist consultation',
          description: 'Skin assessment and treatment plan.',
          durationMinutes: 30,
          price: FREE,
        },
        {
          name: 'Laser hair removal — small area',
          description: 'Upper lip, chin or underarms.',
          durationMinutes: 20,
          price: amd(8000),
        },
        {
          name: 'Laser hair removal — legs',
          description: 'Full legs.',
          durationMinutes: 60,
          price: UNSET,
        },
        {
          name: 'Chemical peel',
          description: 'Medium-depth facial peel.',
          durationMinutes: 45,
          price: amd(18000),
        },
        {
          name: 'Hydrafacial',
          description: 'Deep cleansing and hydration.',
          durationMinutes: 60,
          price: amd(25000),
        },
      ],
      kb: kb(
        section('about', 'About the clinic', [
          fact('about-name', 'Clinic name: [Clinic Name]'),
          fact('about-location', 'Address: [Insert address], [City/Area].'),
          fact('about-devices', 'Our laser: [Specify device model].'),
        ]),
        section('prep', 'Preparation and contraindications', [
          fact(
            'prep-sun',
            'Avoid sunbathing and solarium for 2 weeks before and after laser sessions.',
          ),
          fact(
            'prep-shave',
            'Shave the area 24 hours before laser hair removal; do not wax or pluck for 4 weeks.',
          ),
          fact(
            'prep-contra',
            'Laser and peels are not performed during pregnancy or on irritated skin.',
          ),
        ]),
        section('prices', 'Prices', [
          fact('prices-patch', 'Patch test: Free (or $[Price])'),
          fact('prices-course', 'Course of 6 sessions: [e.g., 10% cheaper than single sessions]'),
          promo('promo-season', 'Autumn offer: 20% off the first laser course.'),
        ]),
      ),
    },
    hy: {
      name: 'Էսթետիկ և լազերային կոսմետոլոգիա',
      description: 'Լազերային էպիլյացիա, դեմքի խնամք, պիլինգներ և ներարկումներ։',
      personaName: 'Լիլիթ',
      greeting: 'Բարև Ձեզ։ Ես Լիլիթն եմ էսթետիկ կլինիկայից ✨ Ինչո՞վ կարող եմ օգնել։',
      fallbackMessage: 'Շնորհակալություն։ Մեր կոսմետոլոգը շուտով կպատասխանի։',
      services: [
        {
          name: 'Կոսմետոլոգի խորհրդատվություն',
          description: 'Մաշկի գնահատում և խնամքի պլան։',
          durationMinutes: 30,
          price: FREE,
        },
        {
          name: 'Լազերային էպիլյացիա — փոքր հատված',
          description: 'Վերին շրթունք, կզակ կամ թևատակեր։',
          durationMinutes: 20,
          price: amd(8000),
        },
        {
          name: 'Լազերային էպիլյացիա — ոտքեր',
          description: 'Ամբողջական ոտքեր։',
          durationMinutes: 60,
          price: UNSET,
        },
        {
          name: 'Քիմիական պիլինգ',
          description: 'Դեմքի միջին խորության պիլինգ։',
          durationMinutes: 45,
          price: amd(18000),
        },
        {
          name: 'Հիդրաֆեյշլ',
          description: 'Խորը մաքրում և խոնավեցում։',
          durationMinutes: 60,
          price: amd(25000),
        },
      ],
      kb: kb(
        section('about', 'Կլինիկայի մասին', [
          fact('about-name', 'Կլինիկայի անվանումը՝ [Կլինիկայի Անվանում]'),
          fact('about-location', 'Հասցեն՝ [Նշել հասցեն], [Քաղաքի/թաղամասի անուն]։'),
          fact('about-devices', 'Մեր լազերը՝ [Նշել սարքի մոդելը]։'),
        ]),
        section('prep', 'Նախապատրաստում և հակացուցումներ', [
          fact('prep-sun', 'Լազերային սեանսից 2 շաբաթ առաջ և հետո խուսափեք արևից և սոլյարիումից։'),
          fact(
            'prep-shave',
            'Լազերային էպիլյացիայից 24 ժամ առաջ սափրեք հատվածը, 4 շաբաթ մի օգտագործեք մոմ կամ ունելի։',
          ),
          fact(
            'prep-contra',
            'Լազերը և պիլինգները չեն կատարվում հղիության ընթացքում կամ գրգռված մաշկի վրա։',
          ),
        ]),
        section('prices', 'Գներ', [
          fact('prices-patch', 'Թեստային սեանս՝ Անվճար (կամ [Գին] դրամ)'),
          fact('prices-course', '6 սեանսի կուրս՝ [օր.՝ 10%-ով ավելի էժան, քան առանձին սեանսները]'),
          promo('promo-season', 'Աշնանային առաջարկ՝ 20% զեղչ առաջին լազերային կուրսի համար։'),
        ]),
      ),
    },
  },
};

const SPA_MASSAGE: SubTemplate = {
  key: 'spa_massage',
  category: 'beauty_spa',
  toneOfVoice: 'warm_casual',
  businessHours: week(open('11:00', '22:00'), open('11:00', '22:00'), open('11:00', '22:00')),
  addendum: [
    'Ask whether the customer prefers a male or female therapist and about any injuries before booking a massage.',
  ],
  locales: {
    en: {
      name: 'Spa & Massage',
      description: 'Massages, spa rituals, sauna and couples programmes.',
      personaName: 'Nare',
      greeting:
        'Hello! I am Nare from the spa 🌿 Would you like to book a massage or a spa ritual?',
      fallbackMessage: 'Thank you! Our spa administrator will reply shortly.',
      services: [
        {
          name: 'Classic massage',
          description: 'Full-body relaxing massage.',
          durationMinutes: 60,
          price: amd(15000),
        },
        {
          name: 'Deep tissue massage',
          description: 'Therapeutic massage for muscle tension.',
          durationMinutes: 60,
          price: amd(18000),
        },
        {
          name: 'Hot stone massage',
          description: 'Massage with warm basalt stones.',
          durationMinutes: 75,
          price: UNSET,
        },
        {
          name: 'Couples spa ritual',
          description: 'Massage for two, sauna and tea.',
          durationMinutes: 120,
          price: amd(45000),
        },
      ],
      kb: kb(
        section('about', 'About the spa', [
          fact('about-name', 'Spa name: [Insert spa name]'),
          fact('about-location', 'Address: [Insert address], [City/Area].'),
          fact('about-facilities', 'Facilities: [List sauna, hammam, pool or relaxation areas].'),
        ]),
        section('rules', 'Before your visit', [
          fact('rules-arrive', 'Please arrive 15 minutes early to change and relax.'),
          fact(
            'rules-health',
            'Tell us about pregnancy, injuries or high blood pressure before a massage.',
          ),
          fact('rules-towels', 'Towels, robes and slippers are provided.'),
        ]),
        section('prices', 'Prices and gifts', [
          fact('prices-sauna', 'Sauna with any 90-minute programme: Free (or $[Price])'),
          fact('prices-certificate', 'Gift certificates: [e.g., for any amount or programme]'),
          promo('promo-weekday', 'Weekday mornings: 15% off classic massage before 14:00.'),
        ]),
      ),
    },
    hy: {
      name: 'Սպա և մերսում',
      description: 'Մերսումներ, սպա ծեսեր, շոգեբաղնիք և զույգերի ծրագրեր։',
      personaName: 'Նարե',
      greeting:
        'Բարև Ձեզ։ Ես Նարեն եմ սպա կենտրոնից 🌿 Ցանկանո՞ւմ եք գրանցվել մերսման կամ սպա ծեսի։',
      fallbackMessage: 'Շնորհակալություն։ Մեր սպա ադմինիստրատորը շուտով կպատասխանի։',
      services: [
        {
          name: 'Դասական մերսում',
          description: 'Ամբողջ մարմնի հանգստացնող մերսում։',
          durationMinutes: 60,
          price: amd(15000),
        },
        {
          name: 'Խորը հյուսվածքների մերսում',
          description: 'Բուժական մերսում մկանային լարվածության դեմ։',
          durationMinutes: 60,
          price: amd(18000),
        },
        {
          name: 'Տաք քարերով մերսում',
          description: 'Մերսում տաք բազալտե քարերով։',
          durationMinutes: 75,
          price: UNSET,
        },
        {
          name: 'Զույգերի սպա ծես',
          description: 'Մերսում երկուսի համար, շոգեբաղնիք և թեյ։',
          durationMinutes: 120,
          price: amd(45000),
        },
      ],
      kb: kb(
        section('about', 'Սպա կենտրոնի մասին', [
          fact('about-name', 'Սպա կենտրոնի անվանումը՝ [Նշել անվանումը]'),
          fact('about-location', 'Հասցեն՝ [Նշել հասցեն], [Քաղաքի/թաղամասի անուն]։'),
          fact(
            'about-facilities',
            'Հարմարություններ՝ [Ցանկ՝ շոգեբաղնիք, համամ, լողավազան կամ հանգստի գոտի]։',
          ),
        ]),
        section('rules', 'Այցից առաջ', [
          fact('rules-arrive', 'Խնդրում ենք գալ 15 րոպե շուտ՝ փոխվելու և հանգստանալու համար։'),
          fact(
            'rules-health',
            'Մերսումից առաջ տեղեկացրեք հղիության, վնասվածքների կամ բարձր ճնշման մասին։',
          ),
          fact('rules-towels', 'Սրբիչները, խալաթները և հողաթափերը տրամադրվում են։'),
        ]),
        section('prices', 'Գներ և նվերներ', [
          fact(
            'prices-sauna',
            'Շոգեբաղնիք ցանկացած 90 րոպեանոց ծրագրի հետ՝ Անվճար (կամ [Գին] դրամ)',
          ),
          fact('prices-certificate', 'Նվեր քարտեր՝ [օրինակ՝ ցանկացած գումարի կամ ծրագրի համար]'),
          promo(
            'promo-weekday',
            'Աշխատանքային օրերի առավոտներ՝ 15% զեղչ դասական մերսման համար մինչև 14:00։',
          ),
        ]),
      ),
    },
  },
};

export const BEAUTY_SPA_TEMPLATES: readonly SubTemplate[] = [
  BEAUTY_SALON,
  AESTHETIC_LASER,
  SPA_MASSAGE,
];
