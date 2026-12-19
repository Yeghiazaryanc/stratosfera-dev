import { FREE, UNSET, fact, kb, open, promo, section, week } from '../authoring';
import type { SubTemplate } from '../schema';

/**
 * Category 5 — Sports, Golf & Fitness (client copy, adapted). Bookable
 * sessions are services; passes, memberships, sections and equipment rental
 * are not time slots and stay KB-only lines.
 */

const GOLF_SPORTS_COURTS: SubTemplate = {
  key: 'golf_sports_courts',
  category: 'sports_fitness',
  toneOfVoice: 'friendly_professional',
  businessHours: week(open('07:00', '23:00'), open('07:00', '23:00'), open('07:00', '23:00')),
  addendum: [
    'For tournaments or corporate events, collect the date, number of players and format and hand off to the manager.',
  ],
  locales: {
    en: {
      name: 'Golf, Tennis & Sports Courts',
      description:
        'Golf bays, tennis / padel courts, indoor fields, pool lanes, sports zones and coaching.',
      personaName: 'Davit',
      greeting: 'Hi! I am Davit from the sports club 🎾 Which court and what time would you like?',
      fallbackMessage: 'Thank you! Our administrator will reply shortly.',
      services: [
        {
          name: 'Golf Tee Time / Simulator Bay',
          description: 'Up to 4 players.',
          durationMinutes: 60,
          price: UNSET,
        },
        { name: 'Tennis / Padel Court Rental — Off-Peak', durationMinutes: 60, price: UNSET },
        {
          name: 'Tennis / Padel Court Rental — Peak Hours / Evening',
          durationMinutes: 60,
          price: UNSET,
        },
        { name: 'Mini-Football / Basketball Indoor Field', durationMinutes: 60, price: UNSET },
        { name: 'Swimming Pool Lane / Aqua Zone Access', durationMinutes: 60, price: UNSET },
        {
          name: 'Shooting Range / Climbing Wall / Specialized Sports Zone',
          durationMinutes: 60,
          price: UNSET,
        },
        { name: 'Private Lesson with Certified Coach', durationMinutes: 60, price: UNSET },
      ],
      kb: kb(
        section('about', 'About the club', [
          fact(
            'welcome',
            'Welcome to our club! Enjoy professional-grade courts, greens, pools, and sports zones with top lighting, equipment rental, and expert coaching.',
          ),
        ]),
        section('courts', 'Courts, Greens, Pool & Sports Zones', [
          fact(
            'court-golf',
            'Golf Tee Time / Simulator Bay (60 min, up to 4 players) — [Count, e.g., 3 bays] — $[Price] / hour',
          ),
          fact(
            'court-tennis-off-peak',
            'Tennis / Padel Court Rental — Off-Peak (60 min) — [Count, e.g., 4 courts] — $[Price] / hour',
          ),
          fact(
            'court-tennis-peak',
            'Tennis / Padel Court Rental — Peak Hours / Evening (60 min) — [Count, e.g., 4 courts] — $[Price] / hour',
          ),
          fact(
            'court-field',
            'Mini-Football / Basketball Indoor Field (60 min) — [Count, e.g., 2 fields] — $[Price] / hour',
          ),
          fact(
            'court-pool',
            'Swimming Pool Lane / Aqua Zone Access (60 min) — [Count, e.g., 6 lanes] — $[Price] / visit',
          ),
          fact(
            'court-zone',
            'Shooting Range / Climbing Wall / Specialized Sports Zone (60 min) — $[Price]',
          ),
          fact('court-coach', 'Private Lesson with Certified Coach (60 min) — $[Price]'),
          fact(
            'court-rental',
            'Equipment Rental (Golf Clubs / Rackets & Balls per session) — $[Price]',
          ),
        ]),
        section('faq', 'FAQ & Club Policies', [
          fact('faq-hours', 'Working Hours: [e.g., Daily 7:00 AM – 11:00 PM]'),
          fact(
            'faq-open-play',
            'Open Play & Women-Only Hours: [e.g., Group Open Play sessions available on weekends; specify if Women-Only pool hours apply]',
          ),
          fact(
            'faq-dress',
            'Dress Code, Sportswear & Gear Rental: [e.g., Please bring your own sportswear; clean non-marking athletic shoes are required for indoor courts (shoe/racket rental available on-site for $[Price] / not provided); swim cap and swimwear required for the pool]',
          ),
          fact('faq-amenities', 'Amenities: Free locker rooms, showers, and towels.'),
          fact(
            'faq-parking',
            'Parking: [e.g., free private guest parking / paid parking $[Price]/hour / street parking]',
          ),
          fact(
            'faq-deposit',
            'Deposit: [Optional: Add your Payment Link (Stripe, PayPal, Square, etc.) & specify if required to confirm]',
          ),
          fact(
            'faq-cancellation',
            'Cancellation: Free cancellation or rescheduling at least 12 hours before session time.',
          ),
          fact('faq-address', 'Location: [Insert Club Address & Google Maps Link]'),
        ]),
        section('offers', 'Special Offers', [
          promo(
            'offer-pass',
            'Multi-Hour / Pass Offer: 15% off when booking a 10-visit or 10-hour pass.',
          ),
        ]),
      ),
    },
    hy: {
      name: 'Գոլֆ, թենիս և սպորտային կորտեր',
      description:
        'Գոլֆի գոտիներ, թենիսի / պադելի կորտեր, փակ դաշտեր, լողավազան, սպորտային գոտիներ և մարզիչներ։',
      personaName: 'Դավիթ',
      greeting: 'Բարև Ձեզ։ Ես Դավիթն եմ սպորտային ակումբից 🎾 Ո՞ր կորտը և ո՞ր ժամը։',
      fallbackMessage: 'Շնորհակալություն։ Մեր ադմինիստրատորը շուտով կպատասխանի։',
      services: [
        {
          name: 'Գոլֆի դաշտ / սիմուլյատոր',
          description: 'Մինչև 4 խաղացող։',
          durationMinutes: 60,
          price: UNSET,
        },
        { name: 'Թենիսի / պադելի կորտ — ցերեկային ժամեր', durationMinutes: 60, price: UNSET },
        { name: 'Թենիսի / պադելի կորտ — երեկոյան պիկ ժամեր', durationMinutes: 60, price: UNSET },
        { name: 'Մինի-ֆուտբոլի / բասկետբոլի դաշտ', durationMinutes: 60, price: UNSET },
        { name: 'Լողավազանի ուղի / ակվա գոտի', durationMinutes: 60, price: UNSET },
        {
          name: 'Կրակարան (տիր) / ժայռամագլցում / սպորտային գոտի',
          durationMinutes: 60,
          price: UNSET,
        },
        { name: 'Անհատական պարապմունք մարզչի հետ', durationMinutes: 60, price: UNSET },
      ],
      kb: kb(
        section('about', 'Ակումբի մասին', [
          fact(
            'welcome',
            'Բարի գալուստ մեր ակումբ։ Մարզվեք պրոֆեսիոնալ կորտերում, դաշտերում, լողավազանում և սպորտային գոտիներում՝ բարձրակարգ լուսավորությամբ և փորձառու մարզիչներով։',
          ),
        ]),
        section('courts', 'Կորտեր, դաշտեր, լողավազան և սպորտային գոտիներ', [
          fact(
            'court-golf',
            'Գոլֆի դաշտ / սիմուլյատոր (60 րոպե, մինչև 4 խաղացող) — [Քանակ, օր.՝ 3 գոտի] — [Գին] դրամ / ժամ',
          ),
          fact(
            'court-tennis-off-peak',
            'Թենիսի / պադելի կորտ — ցերեկային ժամեր (60 րոպե) — [Քանակ, օր.՝ 4 կորտ] — [Գին] դրամ / ժամ',
          ),
          fact(
            'court-tennis-peak',
            'Թենիսի / պադելի կորտ — երեկոյան պիկ ժամեր (60 րոպե) — [Քանակ, օր.՝ 4 կորտ] — [Գին] դրամ / ժամ',
          ),
          fact(
            'court-field',
            'Մինի-ֆուտբոլի / բասկետբոլի դաշտ (60 րոպե) — [Քանակ, օր.՝ 2 դաշտ] — [Գին] դրամ / ժամ',
          ),
          fact(
            'court-pool',
            'Լողավազանի ուղի / ակվա գոտի (60 րոպե) — [Քանակ, օր.՝ 6 ուղի] — [Գին] դրամ / այց',
          ),
          fact(
            'court-zone',
            'Կրակարան (տիր) / ժայռամագլցում / սպորտային գոտի (60 րոպե) — [Գին] դրամ',
          ),
          fact('court-coach', 'Անհատական պարապմունք մարզչի հետ (60 րոպե) — [Գին] դրամ'),
          fact(
            'court-rental',
            'Գույքի վարձույթ (գոլֆի մականներ / ռակետներ և գնդակներ) — [Գին] դրամ',
          ),
        ]),
        section('faq', 'Հաճախ տրվող հարցեր և ակումբի կանոններ', [
          fact('faq-hours', 'Աշխատանքային ժամեր․ [օրինակ՝ Ամեն օր 07:00–23:00]'),
          fact(
            'faq-open-play',
            'Խմբակային խաղեր և կանանց ժամեր․ [օրինակ՝ Առկա են խմբակային խաղեր (Open Play) շաբաթ–կիրակի օրերին, նշել, եթե լողավազանում կան միայն կանանց ժամեր]',
          ),
          fact(
            'faq-dress',
            'Մարզահագուստ, կոշիկներ և վարձույթ․ [օրինակ՝ Մարզահագուստը պետք է բերել Ձեզ հետ, փակ կորտերում պարտադիր են մաքուր, հետք չթողնող սպորտային կոշիկներ (կոշիկների/ռակետների վարձույթ տեղում՝ [Գին] դրամ / չի տրամադրվում), իսկ լողավազանում՝ լողազգեստ և գլխարկ]',
          ),
          fact('faq-amenities', 'Հարմարություններ․ անվճար հանդերձարաններ, ցնցուղներ և սրբիչներ։'),
          fact(
            'faq-parking',
            'Կայանատեղի․ [օրինակ՝ անվճար մասնավոր կայանատեղի / վճարովի կայանատեղի / փողոցային կայանատեղի]',
          ),
          fact(
            'faq-deposit',
            'Նախավճար․ [Ոչ պարտադիր՝ ավելացնել Ձեր վճարման հղումը (բանկային հղում, Idram, Stripe/PayPal) և նշել՝ պարտադիր է, թե ոչ]',
          ),
          fact(
            'faq-cancellation',
            'Չեղարկում․ անվճար չեղարկում կամ տեղափոխում պարապմունքից առնվազն 12 ժամ առաջ։',
          ),
          fact('faq-address', 'Հասցե․ [Նշել ակումբի հասցեն և Google Maps հղումը]'),
        ]),
        section('offers', 'Հատուկ առաջարկներ', [
          promo('offer-pass', 'Ակցիա․ 15% զեղչ 10-ժամյա կամ 10-այցանոց աբոնեմենտ գնելու դեպքում։'),
        ]),
      ),
    },
  },
};

const GYM_FITNESS: SubTemplate = {
  key: 'gym_fitness',
  category: 'sports_fitness',
  toneOfVoice: 'warm_casual',
  businessHours: week(open('07:00', '22:00'), open('09:00', '20:00'), open('09:00', '20:00')),
  addendum: [
    'Ask newcomers about their goal (weight loss, strength, rehabilitation) and offer a trial workout or an introductory session with a trainer.',
  ],
  locales: {
    en: {
      name: 'Gym & Fitness Club',
      description: 'Gym, group classes, personal training, memberships and kids sports sections.',
      personaName: 'Narek',
      greeting: 'Hi! I am Narek from the fitness club 💪 Would you like to book a trial workout?',
      fallbackMessage: 'Thank you! Our team will reply shortly.',
      services: [
        { name: 'First Trial Workout & Fitness Assessment', durationMinutes: 60, price: FREE },
        { name: 'Personal Training Session (1-on-1)', durationMinutes: 60, price: UNSET },
        {
          name: 'Group Class (Pilates / Yoga / CrossFit / Boxing)',
          durationMinutes: 60,
          price: UNSET,
        },
      ],
      kb: kb(
        section('about', 'About the club', [
          fact(
            'welcome',
            'Welcome to our gym! Achieve your fitness and athletic goals with modern equipment, group classes, sports sections, and certified trainers.',
          ),
        ]),
        section('memberships', 'Memberships, Training & Sections', [
          fact(
            'svc-trial',
            'First Trial Workout & Fitness Assessment (60 min) — Free (or $[Price])',
          ),
          fact('svc-day-pass', 'Single Day Pass / Drop-In Visit — $[Price]'),
          fact('svc-month', '1-Month Unlimited Gym Membership — $[Price]'),
          fact('svc-quarter', '3-Month / Quarterly Gym Membership — $[Price]'),
          fact('svc-personal', 'Personal Training Session (1-on-1, 60 min) — $[Price]'),
          fact('svc-group', 'Group Class (Pilates / Yoga / CrossFit / Boxing, 60 min) — $[Price]'),
          fact(
            'svc-kids',
            'Kids & Youth Sports Section (Swimming / Martial Arts / Gymnastics, monthly) — $[Price]',
          ),
        ]),
        section('faq', 'FAQ & Gym Policies', [
          fact(
            'faq-hours',
            'Working Hours: [e.g., Mon–Fri 7:00 AM – 10:00 PM, Sat–Sun 9:00 AM – 8:00 PM]',
          ),
          fact(
            'faq-schedule',
            'Class Schedule: View the full weekly group class schedule at [Insert Schedule Link].',
          ),
          fact(
            'faq-women',
            'Women-Only Zone: [Specify if Women-Only gym zone/hours are available]',
          ),
          fact(
            'faq-sportswear',
            'Sportswear & Shoes: [e.g., Please bring your own sportswear and clean indoor athletic shoes (sportswear/shoes are not provided on-site; towel rental $[Price] / free towels)]',
          ),
          fact(
            'faq-amenities',
            'Amenities: Free lockers, showers, sauna, and drinking water provided.',
          ),
          fact(
            'faq-freeze',
            'Membership Freeze & Age Policy: [e.g., 3-month+ memberships include 14 days freeze; gym access ages 16+, kids sections ages 5–15]',
          ),
          fact(
            'faq-deposit',
            'Deposit: [Optional: Add your Payment Link (Stripe, PayPal, Square, etc.) & specify if required for personal training]',
          ),
          fact(
            'faq-reschedule',
            'Rescheduling: Notify us at least 6 hours ahead to reschedule a personal session.',
          ),
          fact('faq-address', 'Location: [Insert Gym Address & Google Maps Link]'),
          fact(
            'faq-parking',
            'Parking: [e.g., Free member parking / Paid parking $[Price]/hour / Street parking only]',
          ),
        ]),
        section('offers', 'Special Offers', [
          promo(
            'offer-new-member',
            'New Member Offer: Complimentary first personal training session with any 3-month membership.',
          ),
        ]),
      ),
    },
    hy: {
      name: 'Մարզասրահ և ֆիթնես ակումբ',
      description:
        'Մարզասրահ, խմբակային պարապմունքներ, անհատական մարզումներ, աբոնեմենտներ և մանկական սեկցիաներ։',
      personaName: 'Նարեկ',
      greeting:
        'Բարև Ձեզ։ Ես Նարեկն եմ ֆիթնես ակումբից 💪 Ցանկանո՞ւմ եք գրանցվել փորձնական մարզման։',
      fallbackMessage: 'Շնորհակալություն։ Մեր թիմը շուտով կպատասխանի։',
      services: [
        { name: 'Առաջին փորձնական մարզում և խորհրդատվություն', durationMinutes: 60, price: FREE },
        { name: 'Անհատական պարապմունք մարզչի հետ', durationMinutes: 60, price: UNSET },
        {
          name: 'Խմբակային պարապմունք (պիլատես / յոգա / քրոսֆիթ / բռնցքամարտ)',
          durationMinutes: 60,
          price: UNSET,
        },
      ],
      kb: kb(
        section('about', 'Ակումբի մասին', [
          fact(
            'welcome',
            'Բարի գալուստ մեր մարզասրահ։ Հասեք Ձեր լավագույն մարզավիճակին ժամանակակից սարքավորումներով, խմբակային պարապմունքներով, սպորտային սեկցիաներով և պրոֆեսիոնալ մարզիչներով։',
          ),
        ]),
        section('memberships', 'Աբոնեմենտներ, մարզումներ և սեկցիաներ', [
          fact(
            'svc-trial',
            'Առաջին փորձնական մարզում և խորհրդատվություն (60 րոպե) — Անվճար (կամ [Գին] դրամ)',
          ),
          fact('svc-day-pass', 'Մեկանգամյա այցելություն (Day Pass) — [Գին] դրամ'),
          fact('svc-month', '1-ամսյա անսահմանափակ աբոնեմենտ — [Գին] դրամ'),
          fact('svc-quarter', '3-ամսյա աբոնեմենտ — [Գին] դրամ'),
          fact('svc-personal', 'Անհատական պարապմունք մարզչի հետ (60 րոպե) — [Գին] դրամ'),
          fact(
            'svc-group',
            'Խմբակային պարապմունք (պիլատես / յոգա / քրոսֆիթ / բռնցքամարտ, 60 րոպե) — [Գին] դրամ',
          ),
          fact(
            'svc-kids',
            'Մանկական և պատանեկան սպորտային սեկցիաներ (լող / մարտարվեստ / մարմնամարզություն, ամսական) — [Գին] դրամ',
          ),
        ]),
        section('faq', 'Հաճախ տրվող հարցեր և մարզասրահի կանոններ', [
          fact(
            'faq-hours',
            'Աշխատանքային ժամեր․ [օրինակ՝ Երկ–Ուրբ 07:00–22:00, Շբթ–Կիր 09:00–20:00]',
          ),
          fact(
            'faq-schedule',
            'Խմբակային պարապմունքների գրաֆիկ․ շաբաթական գրաֆիկը հասանելի է [Նշել գրաֆիկի հղումը] հղումով։',
          ),
          fact(
            'faq-women',
            'Կանանց գոտի․ [Նշել, եթե առկա է միայն կանանց համար նախատեսված գոտի կամ ժամեր]',
          ),
          fact(
            'faq-sportswear',
            'Մարզահագուստ և կոշիկներ․ [օրինակ՝ Մարզահագուստն ու մաքուր փոխնորդ մարզակոշիկները պետք է բերել Ձեզ հետ (տեղում չեն տրամադրվում), սրբիչների վարձույթ՝ [Գին] դրամ / անվճար սրբիչներ]',
          ),
          fact(
            'faq-amenities',
            'Հարմարություններ․ անվճար պահարաններ, ցնցուղներ, սաունա և խմելու ջուր։',
          ),
          fact(
            'faq-freeze',
            'Աբոնեմենտի սառեցում և տարիք․ [օրինակ՝ 3+ ամսվա աբոնեմենտները ներառում են 14 օր սառեցման հնարավորություն, մարզասրահը՝ 16 տարեկանից, սեկցիաները՝ 5–15 տարեկան]',
          ),
          fact(
            'faq-deposit',
            'Նախավճար․ [Ոչ պարտադիր՝ ավելացնել Ձեր վճարման հղումը (բանկային հղում, Idram, Stripe/PayPal) և նշել՝ պարտադիր է, թե ոչ]',
          ),
          fact(
            'faq-reschedule',
            'Տեղափոխում․ անհատական մարզումը տեղափոխելու համար տեղեկացրեք առնվազն 6 ժամ առաջ։',
          ),
          fact('faq-address', 'Հասցե․ [Նշել մարզասրահի հասցեն և Google Maps հղումը]'),
          fact(
            'faq-parking',
            'Կայանատեղի․ [օրինակ՝ Անվճար կայանատեղի / Վճարովի կայանատեղի / Փողոցային կայանատեղի]',
          ),
        ]),
        section('offers', 'Հատուկ առաջարկներ', [
          promo(
            'offer-new-member',
            'Ակցիա․ 3-ամսյա աբոնեմենտ գնելու դեպքում՝ 1 անհատական մարզում նվեր։',
          ),
        ]),
      ),
    },
  },
};

export const SPORTS_FITNESS_TEMPLATES: readonly SubTemplate[] = [GOLF_SPORTS_COURTS, GYM_FITNESS];
