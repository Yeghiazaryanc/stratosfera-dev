import { UNSET, fact, kb, open, promo, section, week } from '../authoring';
import type { SubTemplate } from '../schema';

/**
 * Category 3 — Hotels & Resorts (client copy, adapted: owner tips removed,
 * `[City/Area]` dropped from the welcome line, amenities / pets / deposit /
 * parking split from their placeholders). Room types are bookable services
 * (per night); extra beds and other add-ons stay KB-only lines.
 */

const ALWAYS = open('00:00', '23:59');
const NIGHT = 1440;

const HOTEL: SubTemplate = {
  key: 'hotel',
  category: 'hospitality',
  toneOfVoice: 'formal',
  businessHours: week(ALWAYS, ALWAYS, ALWAYS),
  bookingMode: 'MULTI_DAY',
  addendum: [
    'For more than 3 rooms or stays longer than 14 nights, collect the details and hand off for a group offer.',
  ],
  locales: {
    en: {
      name: 'Hotel',
      description: 'Rooms and suites with breakfast, check-in rules, children and pet policy.',
      personaName: 'Arev',
      greeting:
        'Good day! I am Arev, the hotel reservations manager. For which dates would you like to stay?',
      fallbackMessage: 'Thank you! Our reservations team will reply shortly.',
      services: [
        {
          name: 'Standard Double / Twin Room',
          description: 'Up to 2 guests.',
          durationMinutes: NIGHT,
          price: UNSET,
        },
        {
          name: 'Superior Room with Balcony / City View',
          description: 'Up to 2 guests + 1 child.',
          durationMinutes: NIGHT,
          price: UNSET,
        },
        {
          name: 'Deluxe King Room',
          description: 'Up to 2 guests + 1 child.',
          durationMinutes: NIGHT,
          price: UNSET,
        },
        {
          name: 'Junior Suite',
          description: 'Up to 3 guests.',
          durationMinutes: NIGHT,
          price: UNSET,
        },
        {
          name: 'Family Two-Room Suite',
          description: 'Up to 4 guests.',
          durationMinutes: NIGHT,
          price: UNSET,
        },
        {
          name: 'Executive / Presidential Suite',
          description: 'Up to 4 guests.',
          durationMinutes: NIGHT,
          price: UNSET,
        },
      ],
      kb: kb(
        section('about', 'About the hotel', [
          fact(
            'welcome',
            'Welcome to our hotel! Enjoy refined comfort, attentive hospitality, and a memorable stay.',
          ),
        ]),
        section('rooms', 'Rooms, Inventory & Rates', [
          fact(
            'room-standard',
            'Standard Double / Twin Room (up to 2 guests) — [Units, e.g., 4 rooms] — $[Price] / night',
          ),
          fact(
            'room-superior',
            'Superior Room with Balcony / City View (up to 2 guests + 1 child) — [Units, e.g., 3 rooms] — $[Price] / night',
          ),
          fact(
            'room-deluxe',
            'Deluxe King Room (up to 2 guests + 1 child) — [Units, e.g., 2 rooms] — $[Price] / night',
          ),
          fact(
            'room-junior',
            'Junior Suite (up to 3 guests) — [Units, e.g., 2 rooms] — $[Price] / night',
          ),
          fact(
            'room-family',
            'Family Two-Room Suite (up to 4 guests) — [Units, e.g., 1 suite] — $[Price] / night',
          ),
          fact(
            'room-executive',
            'Executive / Presidential Suite (up to 4 guests) — [Units, e.g., 1 suite] — $[Price] / night',
          ),
          fact('room-extra-bed', 'Extra Bed / Baby Crib (per night) — $[Price] (Baby crib free)'),
        ]),
        section('faq', 'FAQ & Hotel Policies', [
          fact(
            'faq-checkin',
            'Check-in / Check-out: Check-in from 2:00 PM (14:00), Check-out until 12:00 PM (noon). Early check-in / late check-out subject to availability.',
          ),
          fact(
            'faq-breakfast',
            'Breakfast & Dining: Buffet breakfast is included (served 8:00 AM – 10:30 AM). On-site restaurant and room service available.',
          ),
          fact('faq-children', 'Children Policy: Children under 6 stay free using existing beds.'),
          fact(
            'faq-pets',
            'Pets Policy: [e.g., Pet-friendly! Small/medium pets up to 10 kg allowed in designated rooms for $[Price]/night + $[Price] refundable cleaning deposit; outdoor pet walking area available / Pets are not allowed]',
          ),
          fact('faq-amenities', 'Amenities: Free high-speed Wi-Fi and 24/7 reception.'),
          fact(
            'faq-parking',
            'Parking: [e.g., Free private guest parking / Paid parking $[Price]/day / Valet parking $[Price]/day]',
          ),
          fact(
            'faq-deposit',
            'Deposit: [Optional: Add your Payment Link (Stripe, PayPal, Square, etc.) & specify if required to confirm]',
          ),
          fact(
            'faq-cancellation',
            'Cancellation: Free cancellation or date modification up to 48 hours before check-in (late cancellations are non-refundable).',
          ),
          fact('faq-address', 'Location: [Insert Hotel Address & Google Maps Link]'),
        ]),
        section('offers', 'Special Offers', [
          promo(
            'offer-multi-night',
            'Multi-Night Offer: 10% off stays of 3 nights or more, or complimentary airport transfer for Suite bookings.',
          ),
        ]),
      ),
    },
    hy: {
      name: 'Հյուրանոց',
      description:
        'Սենյակներ և լյուքսեր՝ նախաճաշով, մուտքի կանոններով, երեխաների և կենդանիների քաղաքականությամբ։',
      personaName: 'Արև',
      greeting:
        'Բարի օր։ Ես Արևն եմ՝ հյուրանոցի ամրագրումների մենեջերը։ Ո՞ր ամսաթվերի համար եք ցանկանում ամրագրել։',
      fallbackMessage: 'Շնորհակալություն։ Մեր ամրագրումների թիմը շուտով կպատասխանի։',
      services: [
        {
          name: 'Ստանդարտ երկտեղանի սենյակ',
          description: 'Մինչև 2 հյուր։',
          durationMinutes: NIGHT,
          price: UNSET,
        },
        {
          name: 'Սուպերիոր սենյակ պատշգամբով / տեսարանով',
          description: 'Մինչև 2 հյուր + 1 երեխա։',
          durationMinutes: NIGHT,
          price: UNSET,
        },
        {
          name: 'Դելյուքս սենյակ',
          description: 'Մինչև 2 հյուր + 1 երեխա։',
          durationMinutes: NIGHT,
          price: UNSET,
        },
        {
          name: 'Ջունիոր լյուքս',
          description: 'Մինչև 3 հյուր։',
          durationMinutes: NIGHT,
          price: UNSET,
        },
        {
          name: 'Ընտանեկան երկսենյականոց համար',
          description: 'Մինչև 4 հյուր։',
          durationMinutes: NIGHT,
          price: UNSET,
        },
        {
          name: 'Նախագահական / Executive լյուքս',
          description: 'Մինչև 4 հյուր։',
          durationMinutes: NIGHT,
          price: UNSET,
        },
      ],
      kb: kb(
        section('about', 'Հյուրանոցի մասին', [
          fact(
            'welcome',
            'Բարի գալուստ մեր հյուրանոց։ Վայելեք բարձրակարգ հարմարավետություն, ջերմ հյուրընկալություն և անմոռանալի հանգիստ։',
          ),
        ]),
        section('rooms', 'Սենյակներ, քանակ և գներ', [
          fact(
            'room-standard',
            'Ստանդարտ երկտեղանի սենյակ (մինչև 2 հյուր) — [Քանակ, օրինակ՝ 4 սենյակ] — [Գին] դրամ / գիշեր',
          ),
          fact(
            'room-superior',
            'Սուպերիոր սենյակ պատշգամբով / տեսարանով (մինչև 2 հյուր + 1 երեխա) — [Քանակ, օրինակ՝ 3 սենյակ] — [Գին] դրամ / գիշեր',
          ),
          fact(
            'room-deluxe',
            'Դելյուքս սենյակ (մինչև 2 հյուր + 1 երեխա) — [Քանակ, օրինակ՝ 2 սենյակ] — [Գին] դրամ / գիշեր',
          ),
          fact(
            'room-junior',
            'Ջունիոր լյուքս (մինչև 3 հյուր) — [Քանակ, օրինակ՝ 2 սենյակ] — [Գին] դրամ / գիշեր',
          ),
          fact(
            'room-family',
            'Ընտանեկան երկսենյականոց համար (մինչև 4 հյուր) — [Քանակ, օրինակ՝ 1 համար] — [Գին] դրամ / գիշեր',
          ),
          fact(
            'room-executive',
            'Նախագահական / Executive լյուքս (մինչև 4 հյուր) — [Քանակ, օրինակ՝ 1 համար] — [Գին] դրամ / գիշեր',
          ),
          fact(
            'room-extra-bed',
            'Հավելյալ մահճակալ / մանկական օրորոց (1 գիշեր) — [Գին] դրամ (մանկական օրորոցն անվճար)',
          ),
        ]),
        section('faq', 'Հաճախ տրվող հարցեր և հյուրանոցի կանոններ', [
          fact(
            'faq-checkin',
            'Մուտք և ելք (check-in / check-out)․ մուտքը՝ 14:00-ից, ելքը՝ մինչև 12:00։ Վաղ մուտքը և ուշ ելքը՝ ըստ ազատ համարների առկայության։',
          ),
          fact(
            'faq-breakfast',
            'Նախաճաշ և սնունդ․ նախաճաշը ներառված է արժեքի մեջ (մատուցվում է 08:00–10:30)։ Գործում է նաև ռեստորան և Room Service։',
          ),
          fact(
            'faq-children',
            'Երեխաների կացություն․ մինչև 6 տարեկան երեխաների կացությունն անվճար է առկա մահճակալների օգտագործմամբ։',
          ),
          fact(
            'faq-pets',
            'Կենդանիների մուտք․ [օրինակ՝ Թույլատրվում են փոքր և միջին չափի կենդանիներ մինչև 10 կգ՝ [Գին] դրամ/գիշեր հավելավճարով, առկա է զբոսանքի հատուկ գոտի / Կենդանիներով մուտքն արգելվում է]',
          ),
          fact('faq-amenities', 'Հարմարություններ․ անվճար գերարագ Wi-Fi և 24/7 ընդունարան։'),
          fact(
            'faq-parking',
            'Կայանատեղի․ [օրինակ՝ անվճար մասնավոր կայանատեղի / վճարովի կայանատեղի՝ [Գին] դրամ/օր / Valet կայանատեղի]',
          ),
          fact(
            'faq-deposit',
            'Նախավճար․ [Ոչ պարտադիր՝ ավելացնել Ձեր վճարման հղումը (բանկային հղում, Idram, Stripe/PayPal) և նշել՝ պարտադիր է, թե ոչ]',
          ),
          fact(
            'faq-cancellation',
            'Չեղարկում․ անվճար չեղարկում կամ ամսաթվի փոփոխություն մինչև մուտքից 48 ժամ առաջ (ուշ չեղարկման դեպքում կանխավճարը չի վերադարձվում)։',
          ),
          fact('faq-address', 'Հասցե․ [Նշել հյուրանոցի հասցեն և Google Maps հղումը]'),
        ]),
        section('offers', 'Հատուկ առաջարկներ', [
          promo(
            'offer-multi-night',
            'Հատուկ առաջարկ․ 10% զեղչ 3 և ավելի գիշեր ամրագրելու դեպքում։',
          ),
        ]),
      ),
    },
  },
};

const GUESTHOUSE_RESORT: SubTemplate = {
  key: 'guesthouse_resort',
  category: 'hospitality',
  toneOfVoice: 'warm_casual',
  businessHours: week(open('09:00', '21:00'), open('09:00', '21:00'), open('09:00', '21:00')),
  bookingMode: 'MULTI_DAY',
  addendum: [
    'Ask whether the guests need meals (breakfast or full board) and whether they arrive by car, then mention the matching knowledge-base details.',
  ],
  locales: {
    en: {
      name: 'Guesthouse & Resort',
      description: 'Rooms, cottages and villas with meals, BBQ zones, pool and sauna.',
      personaName: 'Siranush',
      greeting: 'Hello! I am Siranush from the resort 🏡 Which dates and how many guests?',
      fallbackMessage: 'Thank you! We will reply shortly to confirm your stay.',
      services: [
        {
          name: 'Cozy Standard Room',
          description: 'Up to 2 guests.',
          durationMinutes: NIGHT,
          price: UNSET,
        },
        {
          name: 'Family Room with Garden / Mountain View',
          description: 'Up to 4 guests.',
          durationMinutes: NIGHT,
          price: UNSET,
        },
        {
          name: 'Wooden A-Frame / Private Cottage',
          description: 'For 2–4 guests.',
          durationMinutes: NIGHT,
          price: UNSET,
        },
        {
          name: 'Large Family Villa / Two-Story Cottage',
          description: 'Up to 6–8 guests.',
          durationMinutes: NIGHT,
          price: UNSET,
        },
      ],
      kb: kb(
        section('about', 'About the resort', [
          fact(
            'welcome',
            'Welcome to our resort! Escape the city rush and unwind surrounded by fresh air, scenic nature, and cozy comfort.',
          ),
        ]),
        section('rooms', 'Accommodations, Inventory & Rates', [
          fact(
            'room-standard',
            'Cozy Standard Room (up to 2 guests) — [Units, e.g., 4 rooms] — $[Price] / night',
          ),
          fact(
            'room-family',
            'Family Room with Garden / Mountain View (up to 4 guests) — [Units, e.g., 2 rooms] — $[Price] / night',
          ),
          fact(
            'room-cottage',
            'Wooden A-Frame / Private Cottage for 2–4 Guests — [Units, e.g., 3 cottages] — $[Price] / night',
          ),
          fact(
            'room-villa',
            'Large Family Villa / Two-Story Cottage (up to 6–8 guests) — [Units, e.g., 2 villas] — $[Price] / night',
          ),
          fact('room-extra-bed', 'Extra Guest / Additional Bed (per night) — $[Price]'),
        ]),
        section('faq', 'FAQ & Resort Policies', [
          fact(
            'faq-checkin',
            'Check-in / Check-out: Check-in from 2:00 PM (14:00), Check-out until 12:00 PM (noon).',
          ),
          fact(
            'faq-meals',
            'Meals: [e.g., Breakfast included / Full-board option $[Price]/person]',
          ),
          fact(
            'faq-bbq',
            'BBQ & Gazebo: Private BBQ/mangal zone, skewers, tableware, and covered/heated gazebo included for cottage guests.',
          ),
          fact('faq-quiet', 'Quiet Hours: Quiet hours after 11:00 PM.'),
          fact(
            'faq-pool',
            'Pool, Sauna & Activities: [e.g., Heated outdoor pool included; private wood-fired sauna/jacuzzi $[Price]/hour]',
          ),
          fact('faq-children', 'Children Policy: Children under 6 stay free.'),
          fact(
            'faq-pets',
            'Pets Policy: [e.g., Pet-friendly in cottages! Pets allowed for $[Price]/night with dedicated outdoor lawn area; advance notice required for large breeds / Pets not allowed]',
          ),
          fact(
            'faq-deposit',
            'Deposit: [Optional: Add your Payment Link (Stripe, PayPal, Square, etc.) & specify if required to confirm]',
          ),
          fact(
            'faq-cancellation',
            'Cancellation: Free date change or cancellation up to 72 hours before check-in (late cancellations are non-refundable).',
          ),
          fact('faq-address', 'Location & Directions: [Insert Resort Address & Google Maps Link]'),
          fact(
            'faq-parking',
            'Parking: [e.g., Free gated parking on site / Paid parking $[Price]/day]',
          ),
        ]),
        section('offers', 'Special Offers', [
          promo(
            'offer-extended-stay',
            'Weekday / Extended Stay Offer: 15% off Sunday–Thursday stays or 4+ night bookings.',
          ),
        ]),
      ),
    },
    hy: {
      name: 'Հյուրատուն և հանգստյան գոտի',
      description:
        'Սենյակներ, քոթեջներ և վիլլաներ՝ սնունդով, խորովածի գոտիով, լողավազանով և սաունայով։',
      personaName: 'Սիրանուշ',
      greeting: 'Բարև Ձեզ։ Ես Սիրանուշն եմ հանգստյան գոտուց 🏡 Ո՞ր ամսաթվերին և քանի՞ հոգով։',
      fallbackMessage: 'Շնորհակալություն։ Շուտով կպատասխանենք՝ Ձեր կեցությունը հաստատելու համար։',
      services: [
        {
          name: 'Հարմարավետ ստանդարտ սենյակ',
          description: 'Մինչև 2 հյուր։',
          durationMinutes: NIGHT,
          price: UNSET,
        },
        {
          name: 'Ընտանեկան համար այգու / սարերի տեսարանով',
          description: 'Մինչև 4 հյուր։',
          durationMinutes: NIGHT,
          price: UNSET,
        },
        {
          name: 'Առանձին քոթեջ / A-Frame տնակ',
          description: '2–4 հյուրի համար։',
          durationMinutes: NIGHT,
          price: UNSET,
        },
        {
          name: 'Մեծ ընտանեկան վիլլա / երկհարկանի քոթեջ',
          description: 'Մինչև 6–8 հյուր։',
          durationMinutes: NIGHT,
          price: UNSET,
        },
      ],
      kb: kb(
        section('about', 'Հանգստյան տան մասին', [
          fact(
            'welcome',
            'Բարի գալուստ մեր հանգստյան տուն։ Կտրվեք քաղաքի աղմուկից և վայելեք մաքուր օդը, գեղեցիկ բնությունն ու ընտանեկան հարմարավետ հանգիստը։',
          ),
        ]),
        section('rooms', 'Համարներ, քոթեջներ և գներ', [
          fact(
            'room-standard',
            'Հարմարավետ ստանդարտ սենյակ (մինչև 2 հյուր) — [Քանակ, օրինակ՝ 4 սենյակ] — [Գին] դրամ / գիշեր',
          ),
          fact(
            'room-family',
            'Ընտանեկան համար այգու / սարերի տեսարանով (մինչև 4 հյուր) — [Քանակ, օրինակ՝ 2 համար] — [Գին] դրամ / գիշեր',
          ),
          fact(
            'room-cottage',
            'Առանձին քոթեջ / A-Frame տնակ (2–4 հյուր) — [Քանակ, օրինակ՝ 3 քոթեջ] — [Գին] դրամ / գիշեր',
          ),
          fact(
            'room-villa',
            'Մեծ ընտանեկան վիլլա / երկհարկանի քոթեջ (մինչև 6–8 հյուր) — [Քանակ, օրինակ՝ 2 վիլլա] — [Գին] դրամ / գիշեր',
          ),
          fact('room-extra-bed', 'Հավելյալ հյուր / լրացուցիչ մահճակալ (1 գիշեր) — [Գին] դրամ'),
        ]),
        section('faq', 'Հաճախ տրվող հարցեր և հանգստյան տան կանոններ', [
          fact(
            'faq-checkin',
            'Մուտք և ելք (check-in / check-out)․ մուտքը՝ 14:00-ից, ելքը՝ մինչև 12:00։',
          ),
          fact(
            'faq-meals',
            'Սնունդ․ [օրինակ՝ Նախաճաշը ներառված է / 3-անգամյա սնունդ՝ [Գին] դրամ/անձ]',
          ),
          fact(
            'faq-bbq',
            'Խորովածի գոտի և տաղավար․ քոթեջների հյուրերի համար տրամադրվում է անվճար տաղավար (փակ/ջեռուցվող), մանղալի գոտի, շամփուրներ և սպասք։',
          ),
          fact('faq-quiet', 'Լռության ժամեր․ 23:00-ից հետո։'),
          fact(
            'faq-pool',
            'Լողավազան և սաունա․ [օրինակ՝ Բացօթյա տաքացվող լողավազանն անվճար է, փայտով սաունա/ջակուզի՝ [Գին] դրամ/ժամ]',
          ),
          fact('faq-children', 'Երեխաներ․ մինչև 6 տարեկան երեխաներն անվճար են։'),
          fact(
            'faq-pets',
            'Կենդանիներ․ [օրինակ՝ Քոթեջներում թույլատրվում են ընտանի կենդանիներ՝ [Գին] դրամ/գիշեր հավելավճարով, առկա է բացօթյա կանաչ տարածք / Կենդանիներով մուտքն արգելվում է]',
          ),
          fact(
            'faq-deposit',
            'Նախավճար․ [Ոչ պարտադիր՝ ավելացնել Ձեր վճարման հղումը (բանկային հղում, Idram, Stripe/PayPal) և նշել՝ պարտադիր է, թե ոչ]',
          ),
          fact(
            'faq-cancellation',
            'Չեղարկում և ամսաթվի փոփոխություն․ անվճար՝ մինչև մուտքից 72 ժամ առաջ (ուշ չեղարկման դեպքում կանխավճարը չի վերադարձվում)։',
          ),
          fact('faq-address', 'Հասցե․ [Նշել հասցեն և Google Maps հղումը]'),
          fact(
            'faq-parking',
            'Կայանատեղի․ [օրինակ՝ Անվճար պահպանվող կայանատեղի / Վճարովի կայանատեղի]',
          ),
        ]),
        section('offers', 'Հատուկ առաջարկներ', [
          promo(
            'offer-extended-stay',
            'Հատուկ առաջարկ․ 15% զեղչ կիրակի–հինգշաբթի օրերին կամ 4 և ավելի գիշեր ամրագրելու դեպքում։',
          ),
        ]),
      ),
    },
  },
};

export const HOSPITALITY_TEMPLATES: readonly SubTemplate[] = [HOTEL, GUESTHOUSE_RESORT];
