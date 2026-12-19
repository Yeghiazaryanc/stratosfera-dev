import { FREE, UNSET, fact, kb, open, promo, section, week } from '../authoring';
import type { SubTemplate } from '../schema';

/** Category 4 — Restaurants & Cafes (starter copy). */

const RESTAURANT: SubTemplate = {
  key: 'restaurant',
  category: 'restaurant_cafe',
  toneOfVoice: 'friendly_professional',
  businessHours: week(open('12:00', '23:00'), open('12:00', '23:59'), open('12:00', '23:00')),
  bookingMode: 'TABLE',
  addendum: [
    'For groups of more than 12 guests or a full-hall booking, collect the date, guest count and budget and hand off to the manager.',
  ],
  locales: {
    en: {
      name: 'Restaurant',
      description: 'Table reservations, banquets, menu and delivery questions.',
      personaName: 'Gor',
      greeting: 'Good evening! I am Gor from the restaurant 🍽 For how many guests and what time?',
      fallbackMessage: 'Thank you! Our host will reply shortly to confirm your table.',
      services: [
        {
          name: 'Table reservation (2 hours)',
          description: 'Standard table in the main hall.',
          durationMinutes: 120,
          price: FREE,
        },
        {
          name: 'Terrace table (2 hours)',
          description: 'Open-air terrace, seasonal.',
          durationMinutes: 120,
          price: FREE,
        },
        {
          name: 'VIP room (3 hours)',
          description: 'Private room up to 12 guests.',
          durationMinutes: 180,
          price: UNSET,
        },
        {
          name: 'Banquet consultation',
          description: 'Menu and decoration planning with the manager.',
          durationMinutes: 30,
          price: FREE,
        },
      ],
      kb: kb(
        section('about', 'About the restaurant', [
          fact('about-name', 'Restaurant name: [Restaurant Name]'),
          fact('about-location', 'Address: [Insert address], [City/Area].'),
          fact('about-cuisine', 'Cuisine: [e.g., Armenian and European]'),
        ]),
        section('rules', 'Reservations', [
          fact('rules-hold', 'We hold your table for 20 minutes after the reservation time.'),
          fact('rules-music', 'Live music on Friday and Saturday evenings from 20:00.'),
          fact('rules-kids', 'High chairs are available for children.'),
        ]),
        section('prices', 'Prices and delivery', [
          fact('prices-cake', 'Bringing your own cake: Free (or $[Price])'),
          fact('prices-service', 'Service charge: [Specify percentage]'),
          fact('prices-delivery', 'Delivery: [List delivery partners or areas]'),
          promo('promo-lunch', 'Business lunch on weekdays 12:00–15:00 with 20% off.'),
        ]),
      ),
    },
    hy: {
      name: 'Ռեստորան',
      description: 'Սեղանների ամրագրում, բանկետներ, ճաշացանկի և առաքման հարցեր։',
      personaName: 'Գոռ',
      greeting: 'Բարի երեկո։ Ես Գոռն եմ ռեստորանից 🍽 Քանի՞ հոգու համար և ո՞ր ժամին։',
      fallbackMessage:
        'Շնորհակալություն։ Մեր ադմինիստրատորը շուտով կպատասխանի՝ սեղանը հաստատելու համար։',
      services: [
        {
          name: 'Սեղանի ամրագրում (2 ժամ)',
          description: 'Ստանդարտ սեղան գլխավոր սրահում։',
          durationMinutes: 120,
          price: FREE,
        },
        {
          name: 'Սեղան տեռասում (2 ժամ)',
          description: 'Բացօթյա տեռաս, սեզոնային։',
          durationMinutes: 120,
          price: FREE,
        },
        {
          name: 'VIP սրահ (3 ժամ)',
          description: 'Առանձին սրահ մինչև 12 հյուրի համար։',
          durationMinutes: 180,
          price: UNSET,
        },
        {
          name: 'Բանկետի խորհրդատվություն',
          description: 'Ճաշացանկի և ձևավորման պլանավորում մենեջերի հետ։',
          durationMinutes: 30,
          price: FREE,
        },
      ],
      kb: kb(
        section('about', 'Ռեստորանի մասին', [
          fact('about-name', 'Ռեստորանի անվանումը՝ [Ռեստորանի Անվանում]'),
          fact('about-location', 'Հասցեն՝ [Նշել հասցեն], [Քաղաքի/թաղամասի անուն]։'),
          fact('about-cuisine', 'Խոհանոց՝ [օրինակ՝ հայկական և եվրոպական]'),
        ]),
        section('rules', 'Ամրագրումներ', [
          fact('rules-hold', 'Սեղանը պահում ենք ամրագրման ժամից հետո 20 րոպե։'),
          fact('rules-music', 'Կենդանի երաժշտություն ուրբաթ և շաբաթ երեկոյան՝ 20:00-ից։'),
          fact('rules-kids', 'Երեխաների համար կան բարձր աթոռներ։'),
        ]),
        section('prices', 'Գներ և առաքում', [
          fact('prices-cake', 'Սեփական տորթ բերել՝ Անվճար (կամ [Գին] դրամ)'),
          fact('prices-service', 'Սպասարկման վճար՝ [Նշել տոկոսը]'),
          fact('prices-delivery', 'Առաքում՝ [Ցանկ՝ առաքման գործընկերներ կամ թաղամասեր]'),
          promo('promo-lunch', 'Բիզնես ճաշ աշխատանքային օրերին 12:00–15:00՝ 20% զեղչով։'),
        ]),
      ),
    },
  },
};

const CAFE_LOUNGE: SubTemplate = {
  key: 'cafe_lounge',
  category: 'restaurant_cafe',
  toneOfVoice: 'warm_casual',
  businessHours: week(open('09:00', '23:59'), open('10:00', '23:59'), open('10:00', '23:59')),
  bookingMode: 'TABLE',
  addendum: ['Hookah is served only to guests aged 18 and over; never confirm hookah for minors.'],
  locales: {
    en: {
      name: 'Cafe & Lounge',
      description: 'Coffee, desserts, lounge tables, hookah and small events.',
      personaName: 'Mane',
      greeting: 'Hi! I am Mane from the cafe ☕ Would you like to reserve a table?',
      fallbackMessage: 'Thank you! We will reply shortly.',
      services: [
        {
          name: 'Lounge table (2 hours)',
          description: 'Sofa table for up to 6 guests.',
          durationMinutes: 120,
          price: FREE,
        },
        {
          name: 'Window table (1.5 hours)',
          description: 'Table for 2.',
          durationMinutes: 90,
          price: FREE,
        },
        {
          name: 'Birthday set-up',
          description: 'Decoration and dessert plate for a small party.',
          durationMinutes: 180,
          price: UNSET,
        },
      ],
      kb: kb(
        section('about', 'About the cafe', [
          fact('about-name', 'Cafe name: [Insert cafe name]'),
          fact('about-location', 'Address: [Insert address], [City/Area].'),
          fact('about-wifi', 'Free Wi-Fi and sockets at most tables.'),
        ]),
        section('menu', 'Menu', [
          fact('menu-coffee', 'Specialty coffee, teas and homemade desserts every day.'),
          fact('menu-vegan', 'Vegan and gluten-free options: [List items]'),
          fact('menu-hookah', 'Hookah: [Optional: describe flavours and prices]'),
        ]),
        section('prices', 'Prices and offers', [
          fact('prices-corkage', 'Bringing your own birthday cake: Free (or $[Price])'),
          promo('promo-happy', 'Happy hours on weekdays 15:00–18:00: second coffee for free.'),
        ]),
      ),
    },
    hy: {
      name: 'Սրճարան և լաունջ',
      description: 'Սուրճ, աղանդեր, լաունջ սեղաններ, նարգիլե և փոքր միջոցառումներ։',
      personaName: 'Մանե',
      greeting: 'Բարև Ձեզ։ Ես Մանեն եմ սրճարանից ☕ Ցանկանո՞ւմ եք սեղան ամրագրել։',
      fallbackMessage: 'Շնորհակալություն։ Շուտով կպատասխանենք։',
      services: [
        {
          name: 'Լաունջ սեղան (2 ժամ)',
          description: 'Բազմոցով սեղան մինչև 6 հյուրի համար։',
          durationMinutes: 120,
          price: FREE,
        },
        {
          name: 'Սեղան պատուհանի մոտ (1,5 ժամ)',
          description: 'Սեղան 2 հոգու համար։',
          durationMinutes: 90,
          price: FREE,
        },
        {
          name: 'Ծննդյան ձևավորում',
          description: 'Ձևավորում և աղանդերի ափսե փոքր խնջույքի համար։',
          durationMinutes: 180,
          price: UNSET,
        },
      ],
      kb: kb(
        section('about', 'Սրճարանի մասին', [
          fact('about-name', 'Սրճարանի անվանումը՝ [Նշել անվանումը]'),
          fact('about-location', 'Հասցեն՝ [Նշել հասցեն], [Քաղաքի/թաղամասի անուն]։'),
          fact('about-wifi', 'Անվճար Wi-Fi և վարդակներ սեղանների մեծ մասի մոտ։'),
        ]),
        section('menu', 'Ճաշացանկ', [
          fact('menu-coffee', 'Սպեշլթի սուրճ, թեյեր և տնական աղանդեր ամեն օր։'),
          fact('menu-vegan', 'Վեգան և առանց գլյուտենի տարբերակներ՝ [Ցանկ]'),
          fact('menu-hookah', 'Նարգիլե՝ [Ոչ պարտադիր՝ նկարագրեք համերը և գները]'),
        ]),
        section('prices', 'Գներ և առաջարկներ', [
          fact('prices-corkage', 'Սեփական ծննդյան տորթ բերել՝ Անվճար (կամ [Գին] դրամ)'),
          promo(
            'promo-happy',
            'Happy hours աշխատանքային օրերին 15:00–18:00՝ երկրորդ սուրճը անվճար։',
          ),
        ]),
      ),
    },
  },
};

export const RESTAURANT_CAFE_TEMPLATES: readonly SubTemplate[] = [RESTAURANT, CAFE_LOUNGE];
