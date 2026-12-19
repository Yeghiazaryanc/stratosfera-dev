import { FREE, UNSET, amd, fact, kb, open, promo, section, week } from '../authoring';
import type { SubTemplate } from '../schema';

/** Category 6 — Entertainment & Kids Centers (starter copy). */

const ENTERTAINMENT_GAMING: SubTemplate = {
  key: 'entertainment_gaming',
  category: 'entertainment_kids',
  toneOfVoice: 'warm_casual',
  businessHours: week(open('12:00', '23:59'), open('11:00', '23:59'), open('11:00', '23:59')),
  addendum: [
    'Quest rooms and VR zones have minimum and maximum group sizes; confirm the number of players before checking availability.',
  ],
  locales: {
    en: {
      name: 'Entertainment & Gaming',
      description: 'Quest rooms, VR, bowling, billiards and gaming zones.',
      personaName: 'Erik',
      greeting:
        'Hey! I am Erik from the entertainment centre 🎮 What would you like to play and how many players?',
      fallbackMessage: 'Thank you! Our team will reply shortly.',
      services: [
        {
          name: 'Quest room (1 hour)',
          description: '2–6 players, ages 12+.',
          durationMinutes: 60,
          price: amd(20000),
        },
        {
          name: 'VR zone (30 minutes)',
          description: 'Per player, ages 10+.',
          durationMinutes: 30,
          price: amd(4000),
        },
        {
          name: 'Bowling lane (1 hour)',
          description: 'Up to 6 players, shoes included.',
          durationMinutes: 60,
          price: amd(12000),
        },
        {
          name: 'Private gaming room (2 hours)',
          description: 'Consoles and a big screen for up to 8 guests.',
          durationMinutes: 120,
          price: UNSET,
        },
      ],
      kb: kb(
        section('about', 'About the centre', [
          fact('about-name', 'Centre name: [Insert centre name]'),
          fact('about-location', 'Address: [Insert address], [City/Area].'),
          fact('about-zones', 'Zones: [List quests, VR games and other attractions].'),
        ]),
        section('rules', 'Rules', [
          fact(
            'rules-arrive',
            'Please arrive 10 minutes before your session for the safety briefing.',
          ),
          fact('rules-age', 'Children under 12 play quests only with an adult.'),
          fact('rules-food', 'Outside food and drinks are not allowed in the game zones.'),
        ]),
        section('prices', 'Prices and offers', [
          fact('prices-birthday', 'Birthday guest in the quest room: Free (or $[Price])'),
          fact('prices-corporate', 'Corporate packages: [Specify group sizes and prices]'),
          promo('promo-weekday', 'Weekdays before 17:00: 25% off quest rooms.'),
        ]),
      ),
    },
    hy: {
      name: 'Ժամանց և խաղեր',
      description: 'Քվեստ սենյակներ, VR, բոուլինգ, բիլիարդ և խաղային գոտիներ։',
      personaName: 'Էրիկ',
      greeting: 'Բարև։ Ես Էրիկն եմ ժամանցի կենտրոնից 🎮 Ի՞նչ եք ուզում խաղալ և քանի՞ հոգով։',
      fallbackMessage: 'Շնորհակալություն։ Մեր թիմը շուտով կպատասխանի։',
      services: [
        {
          name: 'Քվեստ սենյակ (1 ժամ)',
          description: '2–6 խաղացող, 12 տարեկանից։',
          durationMinutes: 60,
          price: amd(20000),
        },
        {
          name: 'VR գոտի (30 րոպե)',
          description: 'Մեկ խաղացողի համար, 10 տարեկանից։',
          durationMinutes: 30,
          price: amd(4000),
        },
        {
          name: 'Բոուլինգի ուղի (1 ժամ)',
          description: 'Մինչև 6 խաղացող, կոշիկները ներառված են։',
          durationMinutes: 60,
          price: amd(12000),
        },
        {
          name: 'Առանձին խաղասենյակ (2 ժամ)',
          description: 'Կոնսոլներ և մեծ էկրան մինչև 8 հյուրի համար։',
          durationMinutes: 120,
          price: UNSET,
        },
      ],
      kb: kb(
        section('about', 'Կենտրոնի մասին', [
          fact('about-name', 'Կենտրոնի անվանումը՝ [Նշել անվանումը]'),
          fact('about-location', 'Հասցեն՝ [Նշել հասցեն], [Քաղաքի/թաղամասի անուն]։'),
          fact('about-zones', 'Գոտիներ՝ [Ցանկ՝ քվեստներ, VR խաղեր և այլ ատրակցիոններ]։'),
        ]),
        section('rules', 'Կանոններ', [
          fact(
            'rules-arrive',
            'Խնդրում ենք գալ սեանսից 10 րոպե առաջ՝ անվտանգության ճեպազրույցի համար։',
          ),
          fact('rules-age', '12 տարեկանից փոքր երեխաները քվեստներ խաղում են միայն մեծահասակի հետ։'),
          fact('rules-food', 'Խաղային գոտիներում արտաքին սնունդ և ըմպելիքներ չի թույլատրվում։'),
        ]),
        section('prices', 'Գներ և առաջարկներ', [
          fact(
            'prices-birthday',
            'Ծննդյան տղան կամ աղջիկը քվեստ սենյակում՝ Անվճար (կամ [Գին] դրամ)',
          ),
          fact('prices-corporate', 'Կորպորատիվ փաթեթներ՝ [Նշել խմբերի չափերը և գները]'),
          promo(
            'promo-weekday',
            'Աշխատանքային օրերին մինչև 17:00՝ 25% զեղչ քվեստ սենյակների համար։',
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
  businessHours: week(open('11:00', '21:00'), open('10:00', '22:00'), open('10:00', '22:00')),
  addendum: [
    'Always ask for the birthday child’s name and age, the number of children and adults, and any food allergies before suggesting a party package.',
  ],
  locales: {
    en: {
      name: 'Kids Party Center',
      description: 'Birthday packages, animators, play zones and themed parties.',
      personaName: 'Sona',
      greeting: 'Hello! I am Sona from the kids centre 🎈 Are you planning a birthday party?',
      fallbackMessage: 'Thank you! Our event manager will reply shortly.',
      services: [
        {
          name: 'Play zone visit (2 hours)',
          description: 'Per child, ages 2–10.',
          durationMinutes: 120,
          price: amd(3000),
        },
        {
          name: 'Birthday package “Basic” (3 hours)',
          description: 'Party room, animator, up to 10 children.',
          durationMinutes: 180,
          price: amd(80000),
        },
        {
          name: 'Birthday package “Premium” (3 hours)',
          description: 'Themed show, decoration, up to 20 children.',
          durationMinutes: 180,
          price: UNSET,
        },
        {
          name: 'Party planning consultation',
          description: 'Theme, menu and programme with the manager.',
          durationMinutes: 30,
          price: FREE,
        },
      ],
      kb: kb(
        section('about', 'About the centre', [
          fact('about-name', 'Centre name: [Insert centre name]'),
          fact('about-location', 'Address: [Insert address], [City/Area].'),
          fact('about-themes', 'Party themes: [e.g., superheroes, princesses, science show]'),
        ]),
        section('rules', 'Party rules', [
          fact('rules-socks', 'Socks are required in the play zone for children and adults.'),
          fact('rules-food', 'You may bring your own cake; other food is ordered from our menu.'),
          fact(
            'rules-deposit',
            'A deposit confirms the party date; it is refunded if you cancel 7 days in advance.',
          ),
        ]),
        section('prices', 'Prices and extras', [
          fact('prices-adults', 'Adults accompanying children: Free (or $[Price])'),
          fact('prices-extra-child', 'Each extra child above the package limit: $[Price]'),
          fact('prices-photographer', 'Photographer: [Optional: specify price per hour]'),
          promo('promo-weekday', 'Weekday parties (Monday–Thursday): free balloon decoration.'),
        ]),
      ),
    },
    hy: {
      name: 'Մանկական տոնակատարությունների կենտրոն',
      description: 'Ծննդյան փաթեթներ, անիմատորներ, խաղային գոտիներ և թեմատիկ տոներ։',
      personaName: 'Սոնա',
      greeting: 'Բարև Ձեզ։ Ես Սոնան եմ մանկական կենտրոնից 🎈 Ծննդյան տոն եք պլանավորում։',
      fallbackMessage: 'Շնորհակալություն։ Մեր միջոցառումների մենեջերը շուտով կպատասխանի։',
      services: [
        {
          name: 'Այց խաղային գոտի (2 ժամ)',
          description: 'Մեկ երեխայի համար, 2–10 տարեկան։',
          durationMinutes: 120,
          price: amd(3000),
        },
        {
          name: 'Ծննդյան փաթեթ «Բազային» (3 ժամ)',
          description: 'Տոնական սենյակ, անիմատոր, մինչև 10 երեխա։',
          durationMinutes: 180,
          price: amd(80000),
        },
        {
          name: 'Ծննդյան փաթեթ «Պրեմիում» (3 ժամ)',
          description: 'Թեմատիկ շոու, ձևավորում, մինչև 20 երեխա։',
          durationMinutes: 180,
          price: UNSET,
        },
        {
          name: 'Տոնի պլանավորման խորհրդատվություն',
          description: 'Թեմա, ճաշացանկ և ծրագիր մենեջերի հետ։',
          durationMinutes: 30,
          price: FREE,
        },
      ],
      kb: kb(
        section('about', 'Կենտրոնի մասին', [
          fact('about-name', 'Կենտրոնի անվանումը՝ [Նշել անվանումը]'),
          fact('about-location', 'Հասցեն՝ [Նշել հասցեն], [Քաղաքի/թաղամասի անուն]։'),
          fact(
            'about-themes',
            'Տոների թեմաներ՝ [օրինակ՝ սուպերհերոսներ, արքայադուստրեր, գիտական շոու]',
          ),
        ]),
        section('rules', 'Տոնի կանոններ', [
          fact(
            'rules-socks',
            'Խաղային գոտում գուլպաները պարտադիր են և՛ երեխաների, և՛ մեծահասակների համար։',
          ),
          fact(
            'rules-food',
            'Կարող եք բերել Ձեր տորթը, մնացած սնունդը պատվիրվում է մեր ճաշացանկից։',
          ),
          fact(
            'rules-deposit',
            'Կանխավճարը հաստատում է տոնի ամսաթիվը և վերադարձվում է 7 օր առաջ չեղարկելու դեպքում։',
          ),
        ]),
        section('prices', 'Գներ և լրացուցիչ ծառայություններ', [
          fact('prices-adults', 'Երեխաներին ուղեկցող մեծահասակներ՝ Անվճար (կամ [Գին] դրամ)'),
          fact('prices-extra-child', 'Փաթեթի սահմանաչափից ավել յուրաքանչյուր երեխա՝ [Գին] դրամ'),
          fact('prices-photographer', 'Լուսանկարիչ՝ [Ոչ պարտադիր՝ նշեք ժամավճարը]'),
          promo(
            'promo-weekday',
            'Աշխատանքային օրերի տոներ (երկուշաբթի–հինգշաբթի)՝ փուչիկներով ձևավորումը անվճար։',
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
