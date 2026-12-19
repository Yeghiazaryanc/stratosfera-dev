import { UNSET, amd, fact, kb, open, promo, section, week } from '../authoring';
import type { SubTemplate } from '../schema';

/** Category 3 — Hotels & Resorts (starter copy). */

const ALWAYS = open('00:00', '23:59');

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
      description: 'Room reservations with breakfast, check-in rules and amenities.',
      personaName: 'Arev',
      greeting:
        'Good day! I am Arev, the hotel reservations manager. For which dates would you like to stay?',
      fallbackMessage: 'Thank you! Our reservations team will reply shortly.',
      services: [
        {
          name: 'Standard double room',
          description: 'Per night, breakfast included.',
          durationMinutes: 1440,
          price: amd(35000),
        },
        {
          name: 'Superior room',
          description: 'Per night, city view, breakfast included.',
          durationMinutes: 1440,
          price: amd(45000),
        },
        {
          name: 'Junior suite',
          description: 'Per night, living area, breakfast included.',
          durationMinutes: 1440,
          price: UNSET,
        },
        {
          name: 'Family room',
          description: 'Per night, up to 2 adults and 2 children.',
          durationMinutes: 1440,
          price: amd(55000),
        },
      ],
      kb: kb(
        section('about', 'About the hotel', [
          fact('about-name', 'Hotel name: [Hotel Name]'),
          fact('about-location', 'Address: [Insert address], [City/Area].'),
          fact('about-rooms', 'Rooms: [Count, room types].'),
        ]),
        section('stay', 'Check-in and stay', [
          fact('stay-times', 'Check-in from 14:00, check-out until 12:00.'),
          fact('stay-id', 'A passport or ID is required for every guest at check-in.'),
          fact(
            'stay-cancel',
            'Free cancellation up to 48 hours before arrival; later cancellations are charged one night.',
          ),
        ]),
        section('extras', 'Extras', [
          fact('extras-parking', 'Parking: Free (or $[Price] per night)'),
          fact('extras-transfer', 'Airport transfer: $[Price]'),
          fact('extras-pets', 'Pets: [Optional: describe your pet policy]'),
          promo('promo-long', 'Stay 5 nights or more and get 10% off the whole stay.'),
        ]),
      ),
    },
    hy: {
      name: 'Հյուրանոց',
      description: 'Համարների ամրագրում նախաճաշով, մուտքի կանոններով և հարմարություններով։',
      personaName: 'Արև',
      greeting:
        'Բարի օր։ Ես Արևն եմ՝ հյուրանոցի ամրագրումների մենեջերը։ Ո՞ր ամսաթվերի համար եք ցանկանում ամրագրել։',
      fallbackMessage: 'Շնորհակալություն։ Մեր ամրագրումների թիմը շուտով կպատասխանի։',
      services: [
        {
          name: 'Ստանդարտ երկտեղանոց համար',
          description: 'Մեկ գիշեր, նախաճաշը ներառված է։',
          durationMinutes: 1440,
          price: amd(35000),
        },
        {
          name: 'Սուպերիոր համար',
          description: 'Մեկ գիշեր, տեսարան դեպի քաղաք, նախաճաշը ներառված է։',
          durationMinutes: 1440,
          price: amd(45000),
        },
        {
          name: 'Ջունիոր սյուիտ',
          description: 'Մեկ գիշեր, հյուրասենյակով, նախաճաշը ներառված է։',
          durationMinutes: 1440,
          price: UNSET,
        },
        {
          name: 'Ընտանեկան համար',
          description: 'Մեկ գիշեր, մինչև 2 մեծահասակ և 2 երեխա։',
          durationMinutes: 1440,
          price: amd(55000),
        },
      ],
      kb: kb(
        section('about', 'Հյուրանոցի մասին', [
          fact('about-name', 'Հյուրանոցի անվանումը՝ [Հյուրանոցի Անվանում]'),
          fact('about-location', 'Հասցեն՝ [Նշել հասցեն], [Քաղաքի/թաղամասի անուն]։'),
          fact('about-rooms', 'Համարներ՝ [Քանակ, համարների տեսակներ]։'),
        ]),
        section('stay', 'Մուտք և կեցություն', [
          fact('stay-times', 'Մուտքը՝ 14:00-ից, ելքը՝ մինչև 12:00։'),
          fact(
            'stay-id',
            'Մուտքի ժամանակ յուրաքանչյուր հյուրի համար անհրաժեշտ է անձնագիր կամ նույնականացման քարտ։',
          ),
          fact(
            'stay-cancel',
            'Անվճար չեղարկում՝ ժամանումից մինչև 48 ժամ առաջ, ավելի ուշ չեղարկման դեպքում գանձվում է մեկ գիշերվա արժեքը։',
          ),
        ]),
        section('extras', 'Լրացուցիչ ծառայություններ', [
          fact('extras-parking', 'Կայանատեղի՝ Անվճար (կամ [Գին] դրամ մեկ գիշերվա համար)'),
          fact('extras-transfer', 'Տրանսֆեր օդանավակայանից՝ [Գին] դրամ'),
          fact('extras-pets', 'Կենդանիներ՝ [Ոչ պարտադիր՝ նկարագրեք կանոնները]'),
          promo('promo-long', 'Մնացեք 5 և ավելի գիշեր և ստացեք 10% զեղչ ամբողջ կեցության համար։'),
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
    'Ask whether the guests need meals (breakfast, half board) and whether they arrive by car, since mountain roads can be closed in winter.',
  ],
  locales: {
    en: {
      name: 'Guesthouse & Resort',
      description: 'Cottages and guesthouse rooms with meals, nature and activities.',
      personaName: 'Siranush',
      greeting: 'Hello! I am Siranush from the resort 🏡 Which dates and how many guests?',
      fallbackMessage: 'Thank you! We will reply shortly to confirm your stay.',
      services: [
        {
          name: 'Guesthouse room',
          description: 'Per night, breakfast included.',
          durationMinutes: 1440,
          price: amd(25000),
        },
        {
          name: 'Cottage for 4',
          description: 'Per night, kitchen and terrace.',
          durationMinutes: 1440,
          price: amd(60000),
        },
        {
          name: 'Cottage for 8',
          description: 'Per night, barbecue area.',
          durationMinutes: 1440,
          price: UNSET,
        },
      ],
      kb: kb(
        section('about', 'About us', [
          fact('about-name', 'Resort name: [Insert resort name]'),
          fact('about-location', 'We are in [City/Area], [e.g., 40 minutes from Yerevan].'),
          fact(
            'about-road',
            'The road is paved all the way; in winter we recommend a car with winter tyres.',
          ),
        ]),
        section('stay', 'Stay rules', [
          fact('stay-times', 'Check-in from 15:00, check-out until 12:00.'),
          fact('stay-quiet', 'Quiet hours from 23:00 to 08:00.'),
          fact('stay-meals', 'Half board: [Optional: describe lunch or dinner options]'),
        ]),
        section('extras', 'Activities and extras', [
          fact('extras-bbq', 'Barbecue equipment: Free (or $[Price])'),
          fact('extras-horse', 'Horse riding: [Specify provider and price]'),
          promo('promo-weekday', 'Weekday stays (Sunday–Thursday): 15% off cottages.'),
        ]),
      ),
    },
    hy: {
      name: 'Հյուրատուն և հանգստյան գոտի',
      description: 'Տնակներ և հյուրատան սենյակներ՝ սնունդով, բնությամբ և ակտիվ հանգստով։',
      personaName: 'Սիրանուշ',
      greeting: 'Բարև Ձեզ։ Ես Սիրանուշն եմ հանգստյան գոտուց 🏡 Ո՞ր ամսաթվերին և քանի՞ հոգով։',
      fallbackMessage: 'Շնորհակալություն։ Շուտով կպատասխանենք՝ Ձեր կեցությունը հաստատելու համար։',
      services: [
        {
          name: 'Հյուրատան սենյակ',
          description: 'Մեկ գիշեր, նախաճաշը ներառված է։',
          durationMinutes: 1440,
          price: amd(25000),
        },
        {
          name: 'Տնակ 4 հոգու համար',
          description: 'Մեկ գիշեր, խոհանոց և տեռաս։',
          durationMinutes: 1440,
          price: amd(60000),
        },
        {
          name: 'Տնակ 8 հոգու համար',
          description: 'Մեկ գիշեր, խորովածի գոտի։',
          durationMinutes: 1440,
          price: UNSET,
        },
      ],
      kb: kb(
        section('about', 'Մեր մասին', [
          fact('about-name', 'Հանգստյան գոտու անվանումը՝ [Նշել անվանումը]'),
          fact('about-location', 'Գտնվում ենք [Քաղաքի/գյուղի անուն], [օրինակ՝ Երևանից 40 րոպե]։'),
          fact(
            'about-road',
            'Ճանապարհն ամբողջությամբ ասֆալտապատ է, ձմռանը խորհուրդ ենք տալիս ձմեռային անվադողերով մեքենա։',
          ),
        ]),
        section('stay', 'Կեցության կանոններ', [
          fact('stay-times', 'Մուտքը՝ 15:00-ից, ելքը՝ մինչև 12:00։'),
          fact('stay-quiet', 'Լռության ժամեր՝ 23:00-ից մինչև 08:00։'),
          fact('stay-meals', 'Կիսապանսիոն՝ [Ոչ պարտադիր՝ նկարագրեք ճաշի կամ ընթրիքի տարբերակները]'),
        ]),
        section('extras', 'Ակտիվ հանգիստ և լրացուցիչ ծառայություններ', [
          fact('extras-bbq', 'Խորովածի պարագաներ՝ Անվճար (կամ [Գին] դրամ)'),
          fact('extras-horse', 'Ձիարշավ՝ [Նշել կազմակերպչին և գինը]'),
          promo('promo-weekday', 'Աշխատանքային օրեր (կիրակի–հինգշաբթի)՝ 15% զեղչ տնակների համար։'),
        ]),
      ),
    },
  },
};

export const HOSPITALITY_TEMPLATES: readonly SubTemplate[] = [HOTEL, GUESTHOUSE_RESORT];
