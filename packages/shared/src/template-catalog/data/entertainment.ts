import { UNSET, fact, kb, open, promo, section, week } from '../authoring';
import type { SubTemplate } from '../schema';

/**
 * Category 6 — Entertainment & Kids Centers (client copy, adapted). Rooms,
 * lanes and party packages are bookable services; day passes and extras stay
 * KB-only lines. Facts sharing a line with a placeholder are split out.
 */

const ENTERTAINMENT_GAMING: SubTemplate = {
  key: 'entertainment_gaming',
  category: 'entertainment_kids',
  toneOfVoice: 'warm_casual',
  businessHours: week(open('12:00', '23:59'), open('12:00', '23:59'), open('12:00', '23:59')),
  addendum: [
    'Quest rooms and VR zones have minimum and maximum group sizes; confirm the number of players before checking availability.',
  ],
  locales: {
    en: {
      name: 'Entertainment & Gaming Center',
      description:
        'Escape rooms, VR arena, bowling, karaoke, VIP cinema and team-building packages.',
      personaName: 'Erik',
      greeting:
        'Hey! I am Erik from the entertainment centre 🎮 What would you like to play and how many players?',
      fallbackMessage: 'Thank you! Our team will reply shortly.',
      services: [
        {
          name: 'Escape Room / Quest Adventure',
          description: '2–6 players; priced per team.',
          durationMinutes: 60,
          price: UNSET,
        },
        {
          name: 'VR Arena / Multiplayer Virtual Reality Session',
          description: 'Up to 6 players; priced per player.',
          durationMinutes: 60,
          price: UNSET,
        },
        {
          name: 'Bowling Lane Rental',
          description: 'Up to 6 players per lane; shoes included.',
          durationMinutes: 60,
          price: UNSET,
        },
        {
          name: 'Private Karaoke / Party Lounge Room',
          description: 'Up to 12 guests.',
          durationMinutes: 120,
          price: UNSET,
        },
        {
          name: 'Private VIP Cinema Room',
          description: 'Up to 8 guests.',
          durationMinutes: 150,
          price: UNSET,
        },
        {
          name: 'Group Party / Team-Building Combo',
          description: '2 hours of games + private lounge, up to 10 guests.',
          durationMinutes: 120,
          price: UNSET,
        },
      ],
      kb: kb(
        section('about', 'About the center', [
          fact(
            'welcome',
            'Welcome to our entertainment center! Gather your friends or team for thrilling games, private rooms, and unforgettable fun.',
          ),
        ]),
        section('rooms', 'Rooms, Lanes & Packages', [
          fact(
            'room-quest',
            'Escape Room / Quest Adventure (60 min, 2–6 players) — [Count, e.g., 3 rooms] — $[Price] / team',
          ),
          fact(
            'room-vr',
            'VR Arena / Multiplayer Virtual Reality Session (60 min, up to 6 players) — [Count, e.g., 4 stations] — $[Price] / player',
          ),
          fact(
            'room-bowling',
            'Bowling Lane Rental (60 min, up to 6 players per lane) — [Count, e.g., 6 lanes] — $[Price] / hour (shoes included)',
          ),
          fact(
            'room-karaoke',
            'Private Karaoke / Party Lounge Room (120 min, up to 12 guests) — [Count, e.g., 2 rooms] — $[Price] / hour',
          ),
          fact(
            'room-cinema',
            'Private VIP Cinema Room (150 min, up to 8 guests) — [Count, e.g., 2 rooms] — $[Price] / session',
          ),
          fact('room-family-pass', 'Family Day Pass (2 Adults + 2 Kids) — $[Price]'),
          fact(
            'room-team',
            'Group Party / Team-Building Combo (2 hours game + private lounge, up to 10 guests) — $[Price]',
          ),
        ]),
        section('faq', 'FAQ & Venue Policies', [
          fact('faq-hours', 'Working Hours: [e.g., Daily 12:00 PM – 1:00 AM]'),
          fact('faq-quests', 'Quest Themes: [Insert Link to Quest Scenarios/Games]'),
          fact('faq-waiver', 'Safety Waiver: [e.g., Quick digital waiver signed upon arrival]'),
          fact('faq-arrival', 'Arrival: Please arrive 10–15 minutes early for game briefing.'),
          fact(
            'faq-age',
            'Age Rules: [e.g., Escape rooms/VR suitable for ages 12+, or 8+ with adults; non-scary family mode available]',
          ),
          fact(
            'faq-food',
            'Food, Drinks & Birthday Cakes: [e.g., On-site snack bar & drinks available; bringing your own birthday cake is allowed with advance notice]',
          ),
          fact(
            'faq-pets',
            'Pets Policy: [e.g., Service animals welcome / Pets are not permitted inside game zones]',
          ),
          fact(
            'faq-deposit',
            'Deposit: [Optional: Add your Payment Link (Stripe, PayPal, Square, etc.) & specify if required for private rooms/groups]',
          ),
          fact(
            'faq-cancellation',
            'Cancellation: Free cancellation or rescheduling at least 12 hours before session time.',
          ),
          fact('faq-address', 'Location: [Insert Center Address & Google Maps Link]'),
          fact(
            'faq-parking',
            'Parking: [e.g., Free guest parking / Paid parking $[Price]/hour / Street parking only]',
          ),
        ]),
        section('offers', 'Special Offers', [
          promo(
            'offer-birthday',
            'Birthday / Group Offer: Birthday person plays free in a group of 5+ players, or 15% off Mon–Thu daytime bookings.',
          ),
        ]),
      ),
    },
    hy: {
      name: 'Ժամանցի և խաղերի կենտրոն',
      description:
        'Քվեստ սենյակներ, VR արենա, բոուլինգ, կարաոկե, VIP կինոսրահ և թիմբիլդինգ փաթեթներ։',
      personaName: 'Էրիկ',
      greeting: 'Բարև։ Ես Էրիկն եմ ժամանցի կենտրոնից 🎮 Ի՞նչ եք ուզում խաղալ և քանի՞ հոգով։',
      fallbackMessage: 'Շնորհակալություն։ Մեր թիմը շուտով կպատասխանի։',
      services: [
        {
          name: 'Քվեստ / փախուստի սենյակ',
          description: '2–6 խաղացող, գինը՝ թիմի համար։',
          durationMinutes: 60,
          price: UNSET,
        },
        {
          name: 'VR արենա / վիրտուալ իրականության խաղ',
          description: 'Մինչև 6 խաղացող, գինը՝ 1 անձի համար։',
          durationMinutes: 60,
          price: UNSET,
        },
        {
          name: 'Բոուլինգի ուղի',
          description: 'Մինչև 6 խաղացող, կոշիկները ներառված են։',
          durationMinutes: 60,
          price: UNSET,
        },
        {
          name: 'Առանձին կարաոկե / խնջույքի սրահ',
          description: 'Մինչև 12 հյուր։',
          durationMinutes: 120,
          price: UNSET,
        },
        {
          name: 'Առանձին VIP կինոսրահ',
          description: 'Մինչև 8 հյուր։',
          durationMinutes: 150,
          price: UNSET,
        },
        {
          name: 'Ընկերական / թիմբիլդինգ փաթեթ',
          description: '2 ժամ խաղ + առանձին սրահ, մինչև 10 հյուր։',
          durationMinutes: 120,
          price: UNSET,
        },
      ],
      kb: kb(
        section('about', 'Կենտրոնի մասին', [
          fact(
            'welcome',
            'Բարի գալուստ մեր ժամանցի կենտրոն։ Հավաքեք ընկերների կամ գործընկերների թիմը՝ անմոռանալի խաղերի, էմոցիաների և հաճելի ժամանցի համար։',
          ),
        ]),
        section('rooms', 'Սրահներ, ուղիներ և փաթեթներ', [
          fact(
            'room-quest',
            'Քվեստ / փախուստի սենյակ (60 րոպե, 2–6 խաղացող) — [Քանակ, օր.՝ 3 սենյակ] — [Գին] դրամ / թիմ',
          ),
          fact(
            'room-vr',
            'VR արենա / վիրտուալ իրականության խաղ (60 րոպե, մինչև 6 խաղացող) — [Քանակ, օր.՝ 4 գոտի] — [Գին] դրամ / անձ',
          ),
          fact(
            'room-bowling',
            'Բոուլինգի ուղի (60 րոպե, մինչև 6 խաղացող) — [Քանակ, օր.՝ 6 ուղի] — [Գին] դրամ / ժամ (կոշիկները ներառված են)',
          ),
          fact(
            'room-karaoke',
            'Առանձին կարաոկե / խնջույքի սրահ (120 րոպե, մինչև 12 հյուր) — [Քանակ, օր.՝ 2 սրահ] — [Գին] դրամ / ժամ',
          ),
          fact(
            'room-cinema',
            'Առանձին VIP կինոսրահ (150 րոպե, մինչև 8 հյուր) — [Քանակ, օր.՝ 2 սրահ] — [Գին] դրամ / սեանս',
          ),
          fact('room-family-pass', 'Ընտանեկան փաթեթ (2 մեծահասակ + 2 երեխա) — [Գին] դրամ'),
          fact(
            'room-team',
            'Ընկերական / թիմբիլդինգ փաթեթ (2 ժամ խաղ + առանձին սրահ, մինչև 10 հյուր) — [Գին] դրամ',
          ),
        ]),
        section('faq', 'Հաճախ տրվող հարցեր և կենտրոնի կանոններ', [
          fact('faq-hours', 'Աշխատանքային ժամեր․ [օրինակ՝ Ամեն օր 12:00–01:00]'),
          fact(
            'faq-quests',
            'Խաղերի ցանկ և քվեստների սցենարներ․ բոլոր քվեստների և խաղերի նկարագրությանը կարող եք ծանոթանալ [Նշել հղումը] հղումով։',
          ),
          fact(
            'faq-waiver',
            'Անվտանգության համաձայնություն․ [օրինակ՝ ժամանելիս ստորագրվում է կարճ թվային համաձայնություն]',
          ),
          fact(
            'faq-arrival',
            'Ներկայանալու կարգ․ խնդրում ենք մոտենալ 10–15 րոպե շուտ՝ խաղի կանոններին ծանոթանալու համար։',
          ),
          fact(
            'faq-age',
            'Տարիք․ [օրինակ՝ Քվեստներն ու VR-ը նախատեսված են 12+ տարիքի համար, առկա է նաև ոչ սարսափ ընտանեկան ռեժիմ]',
          ),
          fact(
            'faq-food',
            'Սնունդ, խմիչք և տորթ․ [օրինակ՝ Գործում է սրճարան-բար, ծննդյան տորթ բերելը թույլատրվում է նախապես տեղեկացնելու դեպքում]',
          ),
          fact(
            'faq-pets',
            'Կենդանիների մուտք․ [օրինակ՝ Կենդանիներով մուտքը խաղասրահներ արգելվում է]',
          ),
          fact(
            'faq-deposit',
            'Նախավճար․ [Ոչ պարտադիր՝ ավելացնել Ձեր վճարման հղումը (բանկային հղում, Idram, Stripe/PayPal) և նշել՝ պարտադիր է փակ սրահների համար, թե ոչ]',
          ),
          fact('faq-cancellation', 'Չեղարկում․ անվճար չեղարկում առնվազն 12 ժամ առաջ։'),
          fact('faq-address', 'Հասցե․ [Նշել կենտրոնի հասցեն և Google Maps հղումը]'),
          fact(
            'faq-parking',
            'Կայանատեղի․ [օրինակ՝ Անվճար կայանատեղի / Վճարովի կայանատեղի / Փողոցային կայանատեղի]',
          ),
        ]),
        section('offers', 'Հատուկ առաջարկներ', [
          promo(
            'offer-birthday',
            'Ակցիա․ հոբելյարը խաղում է անվճար 5+ հոգանոց խմբի դեպքում, կամ 15% զեղչ Երկ–Հնգ ցերեկային ժամերին։',
          ),
        ]),
      ),
    },
  },
};

const KIDS_PARTY_CENTER: SubTemplate = {
  key: 'kids_party_center',
  category: 'entertainment_kids',
  toneOfVoice: 'warm_casual',
  businessHours: week(open('10:00', '21:00'), open('10:00', '21:00'), open('10:00', '21:00')),
  addendum: [
    'Always ask for the birthday child’s name and age, the number of children and adults, and any food allergies before suggesting a party package.',
  ],
  locales: {
    en: {
      name: 'Kids Play & Party Center',
      description:
        'Play zones, trampolines, birthday party rooms and all-inclusive party packages.',
      personaName: 'Sona',
      greeting: 'Hello! I am Sona from the kids centre 🎈 Are you planning a birthday party?',
      fallbackMessage: 'Thank you! Our event manager will reply shortly.',
      services: [
        { name: 'Single Child Play Zone Pass', durationMinutes: 60, price: UNSET },
        { name: 'Trampoline / Climbing Adventure Zone', durationMinutes: 60, price: UNSET },
        {
          name: 'Private Birthday Party Room Rental',
          description: 'Up to 15 kids + parents.',
          durationMinutes: 180,
          price: UNSET,
        },
        {
          name: '"All-Inclusive" Birthday Package',
          description: '3 hrs room + 1 hr animator/show + kids menu, up to 15 kids.',
          durationMinutes: 180,
          price: UNSET,
        },
      ],
      kb: kb(
        section('about', 'About the center', [
          fact(
            'welcome',
            'Welcome to our kids center! Safe, joyful playtime for children and stress-free, unforgettable birthday parties for parents.',
          ),
        ]),
        section('packages', 'Play Passes & Birthday Packages', [
          fact('pkg-play', 'Single Child Play Zone Pass (60 min / Unlimited day pass) — $[Price]'),
          fact('pkg-trampoline', 'Trampoline / Climbing Adventure Zone (60 min) — $[Price]'),
          fact('pkg-family', 'Family Day Pass (2 Adults + 2 Kids) — $[Price]'),
          fact(
            'pkg-room',
            'Private Birthday Party Room Rental (180 min, up to 15 kids + parents) — [Count, e.g., 3 rooms] — $[Price]',
          ),
          fact(
            'pkg-all-inclusive',
            '"All-Inclusive" Birthday Package (3 hrs room + 1 hr animator/show + kids menu, up to 15 kids) — $[Price]',
          ),
          fact('pkg-extra', 'Extra Child / Additional Animator or Bubble/Science Show — $[Price]'),
        ]),
        section('faq', "FAQ & Parents' Policies", [
          fact('faq-hours', 'Working Hours: [e.g., Daily 10:00 AM – 9:00 PM]'),
          fact(
            'faq-parents',
            'Parents Entry & Waiver: [e.g., Up to 2 parents enter free per child; online safety waiver required at check-in]',
          ),
          fact(
            'faq-vendors',
            'Outside Vendors: [e.g., Outside photographers and balloon decorators are welcome with advance notice]',
          ),
          fact(
            'faq-age',
            'Age Limits: Suitable for ages [e.g., 1–12 years; toddler zone available]',
          ),
          fact(
            'faq-socks',
            'Grip Socks: Non-slip grip socks are mandatory in the play/trampoline zone.',
          ),
          fact('faq-socks-price', 'Grip socks at reception: $[Price]'),
          fact(
            'faq-cake',
            'Birthday Cake & Catering: [e.g., Custom birthday cake allowed; outside food/drinks are not permitted except baby food and birthday cake]',
          ),
          fact(
            'faq-pets',
            "Pets Policy: [e.g., For children's safety and hygiene, pets are not permitted]",
          ),
          fact(
            'faq-deposit',
            'Deposit: [Optional: Add your Payment Link (Stripe, PayPal, Square, etc.) & specify if required to lock a birthday party room]',
          ),
          fact('faq-reschedule', 'Date Change: Free date change up to 48 hours before the party.'),
          fact('faq-address', 'Location: [Insert Center Address & Google Maps Link]'),
          fact('faq-stroller', 'Accessibility: Stroller-friendly entrance.'),
          fact('faq-parking', 'Parking: [e.g., free parking / paid parking $[Price]/hour]'),
        ]),
        section('offers', 'Special Offers', [
          promo('offer-weekday', 'Weekday Party Offer: 15% off Mon–Thu birthday party packages.'),
        ]),
      ),
    },
    hy: {
      name: 'Մանկական խաղերի և տոնակատարությունների կենտրոն',
      description:
        'Խաղային գոտիներ, բատուտներ, ծննդյան սրահներ և «ամեն ինչ ներառված» ծննդյան փաթեթներ։',
      personaName: 'Սոնա',
      greeting: 'Բարև Ձեզ։ Ես Սոնան եմ մանկական կենտրոնից 🎈 Ծննդյան տոն եք պլանավորում։',
      fallbackMessage: 'Շնորհակալություն։ Մեր միջոցառումների մենեջերը շուտով կպատասխանի։',
      services: [
        { name: 'Մանկական խաղասրահի մեկանգամյա մուտք', durationMinutes: 60, price: UNSET },
        { name: 'Բատուտային / մագլցման գոտի', durationMinutes: 60, price: UNSET },
        {
          name: 'Առանձին ծննդյան սրահի վարձույթ',
          description: 'Մինչև 15 երեխա + ծնողներ։',
          durationMinutes: 180,
          price: UNSET,
        },
        {
          name: '«Ամեն ինչ ներառված է» ծննդյան փաթեթ',
          description: '3 ժամ սրահ + 1 ժամ անիմատոր/շոու + մանկական մենյու, մինչև 15 երեխա։',
          durationMinutes: 180,
          price: UNSET,
        },
      ],
      kb: kb(
        section('about', 'Կենտրոնի մասին', [
          fact(
            'welcome',
            'Բարի գալուստ մեր մանկական կենտրոն։ Անվտանգ ու ուրախ խաղեր երեխաների համար և անհոգ, տպավորիչ ծննդյան տոներ ծնողների համար։',
          ),
        ]),
        section('packages', 'Խաղային այցեր և ծննդյան փաթեթներ', [
          fact(
            'pkg-play',
            'Մանկական խաղասրահի մեկանգամյա մուտք (60 րոպե / անսահմանափակ օր) — [Գին] դրամ',
          ),
          fact('pkg-trampoline', 'Բատուտային / մագլցման գոտի (60 րոպե) — [Գին] դրամ'),
          fact('pkg-family', 'Ընտանեկան փաթեթ (2 մեծահասակ + 2 երեխա) — [Գին] դրամ'),
          fact(
            'pkg-room',
            'Առանձին ծննդյան սրահի վարձույթ (180 րոպե, մինչև 15 երեխա + ծնողներ) — [Քանակ, օր.՝ 3 սրահ] — [Գին] դրամ',
          ),
          fact(
            'pkg-all-inclusive',
            '«Ամեն ինչ ներառված է» ծննդյան փաթեթ (3 ժամ սրահ + 1 ժամ անիմատոր/շոու + մանկական մենյու, մինչև 15 երեխա) — [Գին] դրամ',
          ),
          fact(
            'pkg-extra',
            'Հավելյալ երեխա / լրացուցիչ անիմատոր կամ պղպջակների/գիտական շոու — [Գին] դրամ',
          ),
        ]),
        section('faq', 'Հաճախ տրվող հարցեր և կանոններ ծնողների համար', [
          fact('faq-hours', 'Աշխատանքային ժամեր․ [օրինակ՝ Ամեն օր 10:00–21:00]'),
          fact(
            'faq-parents',
            'Ծնողների մուտք․ [օրինակ՝ Յուրաքանչյուր երեխայի հետ մինչև 2 ծնողի մուտքն անվճար է]',
          ),
          fact(
            'faq-vendors',
            'Դրսի մասնագետներ․ [օրինակ՝ Դրսի լուսանկարիչ կամ փուչիկներով ձևավորող հրավիրելը թույլատրվում է նախապես համաձայնեցնելու դեպքում]',
          ),
          fact(
            'faq-age',
            'Տարիքային սահմանափակում․ նախատեսված է [օրինակ՝ 1–12 տարեկան երեխաների համար, առկա է փոքրիկների անվտանգ գոտի]',
          ),
          fact('faq-socks', 'Գուլպաներ․ խաղասրահում պարտադիր են չսահող գուլպաներ։'),
          fact('faq-socks-price', 'Չսահող գուլպաներ ընդունարանում՝ [Գին] դրամ'),
          fact(
            'faq-cake',
            'Տորթ և սնունդ․ [օրինակ՝ Ծննդյան տորթը կարող եք բերել Ձեզ հետ, դրսի այլ սնունդ և խմիչք չի թույլատրվում, բացառությամբ մանկական սննդի]',
          ),
          fact(
            'faq-pets',
            'Կենդանիների մուտք․ [օրինակ՝ Հիգիենայի և երեխաների անվտանգության նկատառումներով կենդանիներով մուտքն արգելվում է]',
          ),
          fact(
            'faq-deposit',
            'Նախավճար․ [Ոչ պարտադիր՝ ավելացնել Ձեր վճարման հղումը (բանկային հղում, Idram, Stripe/PayPal) և նշել՝ պարտադիր է ծննդյան սրահ ամրագրելու համար, թե ոչ]',
          ),
          fact('faq-reschedule', 'Ամսաթվի փոփոխություն․ անվճար՝ տոնից 48 ժամ առաջ։'),
          fact('faq-address', 'Հասցե․ [Նշել կենտրոնի հասցեն և Google Maps հղումը]'),
          fact('faq-stroller', 'Հարմարավետ մուտք․ մուտքը հարմար է մանկասայլակների համար։'),
          fact('faq-parking', 'Կայանատեղի․ [օրինակ՝ անվճար կայանատեղի / վճարովի կայանատեղի]'),
        ]),
        section('offers', 'Հատուկ առաջարկներ', [
          promo(
            'offer-weekday',
            'Ակցիա․ 15% զեղչ երկուշաբթի–հինգշաբթի օրերին ծննդյան փաթեթ ամրագրելու դեպքում։',
          ),
        ]),
      ),
    },
  },
};

export const ENTERTAINMENT_TEMPLATES: readonly SubTemplate[] = [
  ENTERTAINMENT_GAMING,
  KIDS_PARTY_CENTER,
];
