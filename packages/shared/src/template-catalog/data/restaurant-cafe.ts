import { FREE, UNSET, fact, kb, open, section, week } from '../authoring';
import type { SubTemplate } from '../schema';

/**
 * Category 4 — Restaurants & Cafes (client copy, adapted). Each table line is
 * split into a reservation fact ("— Free reservation", stays visible) and a
 * separate table-count line (hidden until the owner fills `[Count, …]`), so a
 * leftover placeholder never hides the free-reservation fact. No promo lines:
 * the client copy has none for this category.
 */

const RESTAURANT: SubTemplate = {
  key: 'restaurant',
  category: 'restaurant_cafe',
  toneOfVoice: 'friendly_professional',
  businessHours: week(open('12:00', '23:59'), open('12:00', '23:59'), open('12:00', '23:59')),
  bookingMode: 'TABLE',
  addendum: [
    'For groups of more than 12 guests or a full-hall booking, collect the date, guest count and budget and hand off to the manager.',
  ],
  locales: {
    en: {
      name: 'Restaurant',
      description:
        'Table, terrace and VIP room reservations, banquets, menu and delivery questions.',
      personaName: 'Gor',
      greeting: 'Good evening! I am Gor from the restaurant 🍽 For how many guests and what time?',
      fallbackMessage: 'Thank you! Our host will reply shortly to confirm your table.',
      services: [
        {
          name: 'Standard Table',
          description: '2–4 guests.',
          durationMinutes: 120,
          price: FREE,
        },
        {
          name: 'Large Family / Group Table',
          description: '5–10 guests.',
          durationMinutes: 150,
          price: FREE,
        },
        {
          name: 'Open-Air Terrace / Patio Table',
          description: '2–6 guests.',
          durationMinutes: 120,
          price: FREE,
        },
        {
          name: 'Private VIP Room',
          description: 'Up to 12 guests.',
          durationMinutes: 180,
          price: UNSET,
        },
      ],
      kb: kb(
        section('about', 'About the restaurant', [
          fact(
            'welcome',
            'Welcome to our restaurant! Enjoy signature dishes, warm hospitality, and an unforgettable dining atmosphere.',
          ),
        ]),
        section('tables', 'Tables, Zones & VIP Rooms', [
          fact('table-standard', 'Standard Table (2–4 guests, default 120 min) — Free reservation'),
          fact(
            'table-group',
            'Large Family / Group Table (5–10 guests, default 150 min) — Free reservation (or $[Price] min spend)',
          ),
          fact(
            'table-terrace',
            'Open-Air Terrace / Patio Table (2–6 guests, default 120 min) — Free reservation',
          ),
          fact(
            'table-vip',
            'Private VIP Room (up to 12 guests, default 180 min) — $[Price] (or $[Price] min spend)',
          ),
          fact(
            'table-counts',
            'Tables available: [Count, e.g., 10 standard tables, 4 group tables, 6 terrace tables, 2 VIP rooms]',
          ),
          fact(
            'table-banquet',
            'Banquet / Celebration Set Menu (per person) — Starting at $[Price]',
          ),
        ]),
        section('faq', 'FAQ & Restaurant Policies', [
          fact(
            'faq-hours',
            'Working Hours & Live Music: [e.g., Daily 12:00 PM – 12:00 AM; Live music Fri–Sun from 8:00 PM]',
          ),
          fact('faq-menu', 'Menu: [Insert Online Menu Link]'),
          fact(
            'faq-delivery',
            'Takeout & Delivery: [e.g., direct phone order / UberEats / DoorDash]',
          ),
          fact(
            'faq-dietary',
            'Dietary Options: [e.g., Vegetarian, vegan, and gluten-free options available—please inform us of severe allergies]',
          ),
          fact(
            'faq-gratuity',
            'Group Gratuity: [e.g., 18% automatic gratuity applies to parties of 6 or more]',
          ),
          fact(
            'faq-table-hold',
            'Table Hold & Late Arrival: Tables are held for 15 minutes past the reservation time; please message us if running late.',
          ),
          fact(
            'faq-birthday',
            'Birthdays, Cakes & Corkage: [e.g., Complimentary birthday dessert! Bringing your own cake is allowed; outside drinks corkage fee $[Price]]',
          ),
          fact(
            'faq-dress',
            'Dress Code: [e.g., Smart Casual — sportswear and beachwear not permitted after 7:00 PM / Casual attire welcome]',
          ),
          fact(
            'faq-pets',
            'Pets Policy: [e.g., Small pets welcome on the outdoor terrace; service animals allowed indoors / Pets not allowed]',
          ),
          fact(
            'faq-kids',
            'Kids & Smoking: [e.g., High chairs available; smoking allowed on Terrace only]',
          ),
          fact(
            'faq-parking',
            'Parking: [e.g., Free private parking / Paid parking $[Price]/hour / Valet parking $[Price]]',
          ),
          fact(
            'faq-deposit',
            'Deposit: [Optional: Add your Payment Link (Stripe, PayPal, Square, etc.) & specify if required for VIP rooms / 8+ guests]',
          ),
          fact(
            'faq-cancellation',
            'Cancellation: Free cancellation at least 4 hours before arrival.',
          ),
          fact('faq-address', 'Location: [Insert Restaurant Address & Google Maps Link]'),
        ]),
      ),
    },
    hy: {
      name: 'Ռեստորան',
      description:
        'Սեղանների, տեռասայի և VIP սրահների ամրագրում, բանկետներ, ճաշացանկի և առաքման հարցեր։',
      personaName: 'Գոռ',
      greeting: 'Բարի երեկո։ Ես Գոռն եմ ռեստորանից 🍽 Քանի՞ հոգու համար և ո՞ր ժամին։',
      fallbackMessage:
        'Շնորհակալություն։ Մեր ադմինիստրատորը շուտով կպատասխանի՝ սեղանը հաստատելու համար։',
      services: [
        {
          name: 'Ստանդարտ սեղան',
          description: '2–4 հյուր։',
          durationMinutes: 120,
          price: FREE,
        },
        {
          name: 'Մեծ ընտանեկան / ընկերական սեղան',
          description: '5–10 հյուր։',
          durationMinutes: 150,
          price: FREE,
        },
        {
          name: 'Բացօթյա պատշգամբ / տեռասա',
          description: '2–6 հյուր։',
          durationMinutes: 120,
          price: FREE,
        },
        {
          name: 'Առանձին VIP սրահ',
          description: 'Մինչև 12 հյուր։',
          durationMinutes: 180,
          price: UNSET,
        },
      ],
      kb: kb(
        section('about', 'Ռեստորանի մասին', [
          fact(
            'welcome',
            'Բարի գալուստ մեր ռեստորան։ Վայելեք հեղինակային խոհանոց, ջերմ հյուրընկալություն և հաճելի մթնոլորտ։',
          ),
        ]),
        section('tables', 'Սեղաններ, գոտիներ և VIP սրահներ', [
          fact(
            'table-standard',
            'Ստանդարտ սեղան (2–4 հյուր, տևողությունը՝ 120 րոպե) — Անվճար ամրագրում',
          ),
          fact(
            'table-group',
            'Մեծ ընտանեկան / ընկերական սեղան (5–10 հյուր, 150 րոպե) — Անվճար (կամ [Գին] դրամ մինիմալ պատվեր)',
          ),
          fact(
            'table-terrace',
            'Բացօթյա պատշգամբ / տեռասա (2–6 հյուր, 120 րոպե) — Անվճար ամրագրում',
          ),
          fact(
            'table-vip',
            'Առանձին VIP սրահ (մինչև 12 հյուր, 180 րոպե) — [Գին] դրամ (կամ [Գին] դրամ մինիմալ պատվեր)',
          ),
          fact(
            'table-counts',
            'Սեղանների քանակը․ [Քանակ, օր.՝ 10 ստանդարտ սեղան, 4 ընտանեկան սեղան, 6 տեռասայի սեղան, 2 VIP սրահ]',
          ),
          fact('table-banquet', 'Բանկետային / տոնական մենյու (1 անձի համար) — սկսած [Գին] դրամից'),
        ]),
        section('faq', 'Հաճախ տրվող հարցեր և ռեստորանի կանոններ', [
          fact(
            'faq-hours',
            'Աշխատանքային ժամեր և կենդանի երաժշտություն․ [օրինակ՝ Ամեն օր 12:00–00:00, կենդանի երաժշտություն Ուրբ–Կիր 20:00-ից]',
          ),
          fact('faq-menu', 'Մենյու․ [Նշել օնլայն մենյուի հղումը]'),
          fact('faq-delivery', 'Առաքում և ինքնառաքում․ [օրինակ՝ հեռախոսազանգով / Yandex / Glovo]'),
          fact(
            'faq-dietary',
            'Դիետիկ սնունդ և ալերգեններ․ [օրինակ՝ Առկա են բուսակերների և առանց գլյուտենի ուտեստներ, խնդրում ենք նախապես տեղեկացնել ալերգիաների մասին]',
          ),
          fact('faq-gratuity', 'Սպասարկման վճար․ [օրինակ՝ 10%]'),
          fact(
            'faq-table-hold',
            'Սեղանի պահպանում․ ամրագրված սեղանը պահվում է 15 րոպե, ուշանալու դեպքում խնդրում ենք նախապես գրել։',
          ),
          fact(
            'faq-birthday',
            'Ծննդյան օրեր, տորթ և խմիչք․ [օրինակ՝ Տոնական աղանդեր ռեստորանի կողմից, Ձեր տորթը բերելը թույլատրվում է, դրսի խմիչքի դեպքում՝ [Գին] դրամ]',
          ),
          fact(
            'faq-dress',
            'Հագուստի կանոն (dress code)․ [օրինակ՝ Smart Casual — մարզային հագուստով մուտքը երեկոյան ժամերին չի թույլատրվում / Ազատ հագուստ]',
          ),
          fact(
            'faq-pets',
            'Կենդանիներ․ [օրինակ՝ Փոքր կենդանիներով թույլատրվում է միայն բացօթյա տեռասայում / Կենդանիներով մուտքն արգելվում է]',
          ),
          fact(
            'faq-kids',
            'Երեխաներ և ծխելու գոտի․ [օրինակ՝ Առկա են մանկական աթոռներ, ծխելը միայն պատշգամբում]',
          ),
          fact(
            'faq-parking',
            'Կայանատեղի․ [օրինակ՝ անվճար կայանատեղի / վճարովի կայանատեղի / Valet կայանատեղի]',
          ),
          fact(
            'faq-deposit',
            'Նախավճար․ [Ոչ պարտադիր՝ ավելացնել Ձեր վճարման հղումը (բանկային հղում, Idram, Stripe/PayPal) և նշել՝ պարտադիր է VIP սրահի / 8+ հյուրի համար, թե ոչ]',
          ),
          fact('faq-cancellation', 'Չեղարկում․ անվճար չեղարկում այցից առնվազն 4 ժամ առաջ։'),
          fact('faq-address', 'Հասցե․ [Նշել ռեստորանի հասցեն և Google Maps հղումը]'),
        ]),
      ),
    },
  },
};

const CAFE_LOUNGE: SubTemplate = {
  key: 'cafe_lounge',
  category: 'restaurant_cafe',
  toneOfVoice: 'warm_casual',
  businessHours: week(open('09:00', '23:59'), open('09:00', '23:59'), open('09:00', '23:59')),
  bookingMode: 'TABLE',
  addendum: ['Hookah is served only to guests aged 18 and over; never confirm hookah for minors.'],
  locales: {
    en: {
      name: 'Cafe & Lounge',
      description: 'Coffee, desserts, cocktails, lounge booths, VIP / gaming rooms and hookah.',
      personaName: 'Mane',
      greeting: 'Hi! I am Mane from the cafe ☕ Would you like to reserve a table?',
      fallbackMessage: 'Thank you! We will reply shortly.',
      services: [
        {
          name: 'Cozy Cafe Table',
          description: '1–4 guests.',
          durationMinutes: 90,
          price: FREE,
        },
        {
          name: 'Lounge Sofa / Group Booth',
          description: '4–8 guests.',
          durationMinutes: 120,
          price: FREE,
        },
        {
          name: 'Private Gaming / Movie / VIP Lounge Booth',
          description: 'Up to 8 guests; priced per hour.',
          durationMinutes: 120,
          price: UNSET,
        },
      ],
      kb: kb(
        section('about', 'About the cafe', [
          fact(
            'welcome',
            'Welcome to our cafe & lounge! Drop by for specialty coffee, fresh desserts, signature cocktails, and a relaxed vibe.',
          ),
        ]),
        section('tables', 'Tables & Lounge Zones', [
          fact('table-cafe', 'Cozy Cafe Table (1–4 guests, default 90 min) — Free reservation'),
          fact(
            'table-booth',
            'Lounge Sofa / Group Booth (4–8 guests, default 120 min) — Free reservation (or $[Price] min spend)',
          ),
          fact(
            'table-vip',
            'Private Gaming / Movie / VIP Lounge Booth (up to 8 guests, default 120 min) — $[Price] / hour',
          ),
          fact(
            'table-counts',
            'Tables available: [Count, e.g., 8 cafe tables, 4 lounge booths, 2 VIP rooms]',
          ),
        ]),
        section('faq', 'FAQ & Cafe / Lounge Policies', [
          fact('faq-hours', 'Working Hours: [e.g., Daily 9:00 AM – 1:00 AM]'),
          fact('faq-menu', 'Menu: [Insert Online Menu Link]'),
          fact(
            'faq-delivery',
            'Takeout & Delivery: [e.g., direct phone order / UberEats / DoorDash]',
          ),
          fact(
            'faq-dietary',
            'Dietary Options: [e.g., Plant-based milk, vegetarian, and gluten-free options available—please inform us of severe allergies]',
          ),
          fact(
            'faq-gratuity',
            'Group Gratuity: [e.g., 18% automatic gratuity applies to parties of 6 or more]',
          ),
          fact('faq-wifi', 'Wi-Fi & Laptops: Free high-speed Wi-Fi and power outlets available.'),
          fact('faq-games', 'Board Games: [e.g., Board games available free for guests]'),
          fact(
            'faq-hookah',
            'Hookah, Terrace & Smoking: [e.g., Signature hookah available from $[Price]; smoking permitted on Terrace / Lounge zone]',
          ),
          fact('faq-dress', 'Dress Code: [e.g., Casual / Smart Casual attire]'),
          fact(
            'faq-pets',
            'Pets Policy: [e.g., Pet-friendly on the outdoor patio / Pets not allowed]',
          ),
          fact(
            'faq-table-hold',
            'Table Hold & Pre-Order: Tables are held for 15 minutes. Custom celebration cakes and group sets available upon advance request.',
          ),
          fact(
            'faq-deposit',
            'Deposit: [Optional: Add your Payment Link (Stripe, PayPal, Square, etc.) & specify if required for VIP booths]',
          ),
          fact(
            'faq-cancellation',
            'Cancellation: Free cancellation at least 2 hours before arrival.',
          ),
          fact('faq-address', 'Location: [Insert Cafe Address & Google Maps Link]'),
          fact(
            'faq-parking',
            'Parking: [e.g., Free parking / Paid parking $[Price]/hour / Street parking only]',
          ),
        ]),
      ),
    },
    hy: {
      name: 'Սրճարան և լաունջ',
      description: 'Սուրճ, աղանդեր, կոկտեյլներ, լաունջ գոտիներ, VIP / խաղային սրահներ և նարգիլե։',
      personaName: 'Մանե',
      greeting: 'Բարև Ձեզ։ Ես Մանեն եմ սրճարանից ☕ Ցանկանո՞ւմ եք սեղան ամրագրել։',
      fallbackMessage: 'Շնորհակալություն։ Շուտով կպատասխանենք։',
      services: [
        {
          name: 'Հարմարավետ սեղան',
          description: '1–4 հյուր։',
          durationMinutes: 90,
          price: FREE,
        },
        {
          name: 'Լաունջ բազմոց / ընկերական գոտի',
          description: '4–8 հյուր։',
          durationMinutes: 120,
          price: FREE,
        },
        {
          name: 'Առանձին VIP / խաղային սրահ',
          description: 'Մինչև 8 հյուր, գինը՝ ժամավճարով։',
          durationMinutes: 120,
          price: UNSET,
        },
      ],
      kb: kb(
        section('about', 'Սրճարանի մասին', [
          fact(
            'welcome',
            'Բարի գալուստ մեր սրճարան և լաունջ։ Համեցեք վայելելու թարմ սուրճ, աղանդեր, հեղինակային կոկտեյլներ և հաճելի միջավայր։',
          ),
        ]),
        section('tables', 'Սեղաններ և լաունջ գոտիներ', [
          fact(
            'table-cafe',
            'Հարմարավետ սեղան (1–4 հյուր, տևողությունը՝ 90 րոպե) — Անվճար ամրագրում',
          ),
          fact(
            'table-booth',
            'Լաունջ բազմոց / ընկերական գոտի (4–8 հյուր, 120 րոպե) — Անվճար (կամ [Գին] դրամ մինիմալ պատվեր)',
          ),
          fact(
            'table-vip',
            'Առանձին VIP / խաղային սրահ (մինչև 8 հյուր, 120 րոպե) — [Գին] դրամ / ժամ',
          ),
          fact(
            'table-counts',
            'Սեղանների քանակը․ [Քանակ, օր.՝ 8 սեղան, 4 լաունջ գոտի, 2 VIP սրահ]',
          ),
        ]),
        section('faq', 'Հաճախ տրվող հարցեր և կանոններ', [
          fact('faq-hours', 'Աշխատանքային ժամեր․ [օրինակ՝ Ամեն օր 09:00–01:00]'),
          fact('faq-menu', 'Մենյու․ [Նշել օնլայն մենյուի հղումը]'),
          fact('faq-delivery', 'Առաքում և ինքնառաքում․ [օրինակ՝ հեռախոսազանգով / Yandex / Glovo]'),
          fact(
            'faq-dietary',
            'Դիետիկ սնունդ և ալերգեններ․ [օրինակ՝ Առկա են բուսական կաթ, բուսակերների և առանց գլյուտենի տարբերակներ, խնդրում ենք նախապես տեղեկացնել ալերգիաների մասին]',
          ),
          fact('faq-gratuity', 'Սպասարկման վճար․ [օրինակ՝ 10%]'),
          fact('faq-wifi', 'Wi-Fi․ անվճար գերարագ Wi-Fi հյուրերի համար։'),
          fact('faq-games', 'Սեղանի խաղեր․ հյուրերի համար առկա են սեղանի խաղեր։'),
          fact(
            'faq-hookah',
            'Նարգիլե և ծխելու գոտի․ [օրինակ՝ Նարգիլե սկսած [Գին] դրամից, ծխելը թույլատրվում է տեռասայում / լաունջ գոտում]',
          ),
          fact('faq-dress', 'Հագուստի կանոն (dress code)․ [օրինակ՝ Ազատ / Smart Casual հագուստ]'),
          fact(
            'faq-pets',
            'Կենդանիներ․ [օրինակ՝ Փոքր կենդանիներով թույլատրվում է տեռասայում / Կենդանիներով մուտքն արգելվում է]',
          ),
          fact(
            'faq-table-hold',
            'Սեղանի պահպանում․ ամրագրված սեղանը պահվում է 15 րոպե։ Ընդունվում են նաև տոնական տորթերի նախնական պատվերներ։',
          ),
          fact(
            'faq-deposit',
            'Նախավճար․ [Ոչ պարտադիր՝ ավելացնել Ձեր վճարման հղումը (բանկային հղում, Idram, Stripe/PayPal) և նշել՝ պարտադիր է VIP սրահի համար, թե ոչ]',
          ),
          fact('faq-cancellation', 'Չեղարկում․ անվճար չեղարկում այցից 2 ժամ առաջ։'),
          fact('faq-address', 'Հասցե․ [Նշել սրճարանի հասցեն և Google Maps հղումը]'),
          fact(
            'faq-parking',
            'Կայանատեղի․ [օրինակ՝ Անվճար կայանատեղի / Վճարովի կայանատեղի / Փողոցային կայանատեղի]',
          ),
        ]),
      ),
    },
  },
};

export const RESTAURANT_CAFE_TEMPLATES: readonly SubTemplate[] = [RESTAURANT, CAFE_LOUNGE];
