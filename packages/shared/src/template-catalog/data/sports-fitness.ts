import { FREE, UNSET, amd, fact, kb, open, promo, section, week } from '../authoring';
import type { SubTemplate } from '../schema';

/** Category 5 — Sports, Golf & Fitness (starter copy). */

const GOLF_SPORTS_COURTS: SubTemplate = {
  key: 'golf_sports_courts',
  category: 'sports_fitness',
  toneOfVoice: 'friendly_professional',
  businessHours: week(open('08:00', '23:00'), open('08:00', '23:00'), open('08:00', '22:00')),
  addendum: [
    'For tournaments or corporate events, collect the date, number of players and format and hand off to the manager.',
  ],
  locales: {
    en: {
      name: 'Golf & Sports Courts',
      description: 'Tennis, padel and football courts, golf simulator and coaching.',
      personaName: 'Davit',
      greeting: 'Hi! I am Davit from the sports club 🎾 Which court and what time would you like?',
      fallbackMessage: 'Thank you! Our administrator will reply shortly.',
      services: [
        {
          name: 'Tennis court (1 hour)',
          description: 'Hard court, up to 4 players.',
          durationMinutes: 60,
          price: amd(8000),
        },
        {
          name: 'Padel court (1.5 hours)',
          description: 'Glass court, up to 4 players.',
          durationMinutes: 90,
          price: amd(15000),
        },
        {
          name: 'Golf simulator (1 hour)',
          description: 'Up to 4 players, clubs included.',
          durationMinutes: 60,
          price: UNSET,
        },
        {
          name: 'Trial lesson with a coach',
          description: 'Introductory lesson for beginners.',
          durationMinutes: 60,
          price: FREE,
        },
      ],
      kb: kb(
        section('about', 'About the club', [
          fact('about-name', 'Club name: [Insert club name]'),
          fact('about-location', 'Address: [Insert address], [City/Area].'),
          fact('about-courts', 'Courts: [Count, surface types].'),
        ]),
        section('rules', 'Club rules', [
          fact(
            'rules-shoes',
            'Clean sports shoes with non-marking soles are required on all courts.',
          ),
          fact('rules-cancel', 'Cancel at least 12 hours before your booking.'),
          fact('rules-showers', 'Changing rooms and showers are available for all players.'),
        ]),
        section('prices', 'Equipment and memberships', [
          fact('prices-rackets', 'Racket rental: Free (or $[Price])'),
          fact('prices-membership', 'Monthly membership: $[Price]'),
          promo('promo-morning', 'Weekday mornings before 12:00: 20% off any court.'),
        ]),
      ),
    },
    hy: {
      name: 'Գոլֆ և սպորտային կորտեր',
      description: 'Թենիսի, պադելի և ֆուտբոլի կորտեր, գոլֆի սիմուլյատոր և մարզչական դասեր։',
      personaName: 'Դավիթ',
      greeting: 'Բարև Ձեզ։ Ես Դավիթն եմ սպորտային ակումբից 🎾 Ո՞ր կորտը և ո՞ր ժամը։',
      fallbackMessage: 'Շնորհակալություն։ Մեր ադմինիստրատորը շուտով կպատասխանի։',
      services: [
        {
          name: 'Թենիսի կորտ (1 ժամ)',
          description: 'Կոշտ ծածկույթ, մինչև 4 խաղացող։',
          durationMinutes: 60,
          price: amd(8000),
        },
        {
          name: 'Պադելի կորտ (1,5 ժամ)',
          description: 'Ապակե կորտ, մինչև 4 խաղացող։',
          durationMinutes: 90,
          price: amd(15000),
        },
        {
          name: 'Գոլֆի սիմուլյատոր (1 ժամ)',
          description: 'Մինչև 4 խաղացող, մականները ներառված են։',
          durationMinutes: 60,
          price: UNSET,
        },
        {
          name: 'Փորձնական դաս մարզչի հետ',
          description: 'Ծանոթական դաս սկսնակների համար։',
          durationMinutes: 60,
          price: FREE,
        },
      ],
      kb: kb(
        section('about', 'Ակումբի մասին', [
          fact('about-name', 'Ակումբի անվանումը՝ [Նշել անվանումը]'),
          fact('about-location', 'Հասցեն՝ [Նշել հասցեն], [Քաղաքի/թաղամասի անուն]։'),
          fact('about-courts', 'Կորտեր՝ [Քանակ, ծածկույթի տեսակներ]։'),
        ]),
        section('rules', 'Ակումբի կանոններ', [
          fact(
            'rules-shoes',
            'Բոլոր կորտերում պարտադիր են մաքուր սպորտային կոշիկներ՝ հետք չթողնող ներբաններով։',
          ),
          fact('rules-cancel', 'Չեղարկեք ամրագրումը առնվազն 12 ժամ առաջ։'),
          fact('rules-showers', 'Բոլոր խաղացողների համար կան հանդերձարաններ և ցնցուղներ։'),
        ]),
        section('prices', 'Գույք և աբոնեմենտներ', [
          fact('prices-rackets', 'Ռակետի վարձույթ՝ Անվճար (կամ [Գին] դրամ)'),
          fact('prices-membership', 'Ամսական աբոնեմենտ՝ [Գին] դրամ'),
          promo(
            'promo-morning',
            'Աշխատանքային օրերի առավոտներ մինչև 12:00՝ 20% զեղչ ցանկացած կորտի համար։',
          ),
        ]),
      ),
    },
  },
};

const GYM_FITNESS: SubTemplate = {
  key: 'gym_fitness',
  category: 'sports_fitness',
  toneOfVoice: 'warm_casual',
  businessHours: week(open('07:00', '23:00'), open('09:00', '21:00'), open('09:00', '21:00')),
  addendum: [
    'Ask newcomers about their goal (weight loss, strength, rehabilitation) and offer a trial workout or an introductory session with a trainer.',
  ],
  locales: {
    en: {
      name: 'Gym & Fitness',
      description: 'Gym, group classes, personal training and memberships.',
      personaName: 'Narek',
      greeting: 'Hi! I am Narek from the fitness club 💪 Would you like to book a trial workout?',
      fallbackMessage: 'Thank you! Our team will reply shortly.',
      services: [
        {
          name: 'Trial workout',
          description: 'First visit with a gym introduction.',
          durationMinutes: 60,
          price: FREE,
        },
        {
          name: 'Personal training',
          description: 'One-on-one session with a trainer.',
          durationMinutes: 60,
          price: amd(10000),
        },
        {
          name: 'Group class',
          description: 'Yoga, pilates or functional training.',
          durationMinutes: 60,
          price: amd(4000),
        },
        {
          name: 'Body composition analysis',
          description: 'InBody scan and trainer recommendations.',
          durationMinutes: 20,
          price: UNSET,
        },
      ],
      kb: kb(
        section('about', 'About the club', [
          fact('about-name', 'Club name: [Insert club name]'),
          fact('about-location', 'Address: [Insert address], [City/Area].'),
          fact('about-trainers', 'Our trainers: [Specialty, certifications].'),
        ]),
        section('rules', 'Club rules', [
          fact('rules-towel', 'Please bring a towel and clean indoor shoes.'),
          fact(
            'rules-age',
            'Members must be at least 16 years old; younger teens train with a trainer.',
          ),
          fact('rules-schedule', 'Group class schedule: [List days and times]'),
        ]),
        section('prices', 'Memberships', [
          fact('prices-locker', 'Locker and showers: Free (or $[Price])'),
          fact('prices-monthly', 'Monthly membership: $[Price]'),
          promo('promo-friend', 'Bring a friend in December: both get one week free.'),
        ]),
      ),
    },
    hy: {
      name: 'Մարզասրահ և ֆիթնես',
      description: 'Մարզասրահ, խմբային պարապմունքներ, անհատական մարզումներ և աբոնեմենտներ։',
      personaName: 'Նարեկ',
      greeting:
        'Բարև Ձեզ։ Ես Նարեկն եմ ֆիթնես ակումբից 💪 Ցանկանո՞ւմ եք գրանցվել փորձնական մարզման։',
      fallbackMessage: 'Շնորհակալություն։ Մեր թիմը շուտով կպատասխանի։',
      services: [
        {
          name: 'Փորձնական մարզում',
          description: 'Առաջին այց՝ մարզասրահին ծանոթացմամբ։',
          durationMinutes: 60,
          price: FREE,
        },
        {
          name: 'Անհատական մարզում',
          description: 'Մարզում մարզչի հետ առանձին։',
          durationMinutes: 60,
          price: amd(10000),
        },
        {
          name: 'Խմբային պարապմունք',
          description: 'Յոգա, պիլատես կամ ֆունկցիոնալ մարզում։',
          durationMinutes: 60,
          price: amd(4000),
        },
        {
          name: 'Մարմնի կազմի վերլուծություն',
          description: 'InBody հետազոտություն և մարզչի խորհուրդներ։',
          durationMinutes: 20,
          price: UNSET,
        },
      ],
      kb: kb(
        section('about', 'Ակումբի մասին', [
          fact('about-name', 'Ակումբի անվանումը՝ [Նշել անվանումը]'),
          fact('about-location', 'Հասցեն՝ [Նշել հասցեն], [Քաղաքի/թաղամասի անուն]։'),
          fact('about-trainers', 'Մեր մարզիչները՝ [Մասնագիտացում, հավաստագրեր]։'),
        ]),
        section('rules', 'Ակումբի կանոններ', [
          fact('rules-towel', 'Խնդրում ենք վերցնել սրբիչ և մաքուր սպորտային կոշիկներ։'),
          fact(
            'rules-age',
            'Անդամները պետք է լինեն առնվազն 16 տարեկան, ավելի փոքր դեռահասները մարզվում են մարզչի հետ։',
          ),
          fact('rules-schedule', 'Խմբային պարապմունքների ժամանակացույց՝ [Ցանկ՝ օրեր և ժամեր]'),
        ]),
        section('prices', 'Աբոնեմենտներ', [
          fact('prices-locker', 'Պահարան և ցնցուղներ՝ Անվճար (կամ [Գին] դրամ)'),
          fact('prices-monthly', 'Ամսական աբոնեմենտ՝ [Գին] դրամ'),
          promo('promo-friend', 'Դեկտեմբերին բերեք ընկերոջը՝ երկուսդ էլ կստանաք մեկ շաբաթ անվճար։'),
        ]),
      ),
    },
  },
};

export const SPORTS_FITNESS_TEMPLATES: readonly SubTemplate[] = [GOLF_SPORTS_COURTS, GYM_FITNESS];
