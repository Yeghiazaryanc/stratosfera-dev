import type { IndustryCategory } from '../schema';

/** 7 main categories (Step 1 of the template picker). */
export const CATEGORIES: readonly IndustryCategory[] = [
  {
    key: 'medical_dental',
    promptKey: 'medical_dental_prompt',
    industryKeys: ['medical', 'dental'],
    name: { en: 'Medical Clinics & Dentistry', hy: 'Բժշկական կլինիկաներ և ստոմատոլոգիա' },
    description: {
      en: 'Consultations, check-ups and treatments with preparation and aftercare guidance.',
      hy: 'Խորհրդատվություններ, հետազոտություններ և բուժում՝ նախապատրաստման և խնամքի ցուցումներով։',
    },
  },
  {
    key: 'beauty_spa',
    promptKey: 'beauty_spa_prompt',
    industryKeys: ['beauty_salon', 'aesthetic_laser', 'spa_massage'],
    name: {
      en: 'Beauty Salons, Spa & Aesthetic Cosmetology',
      hy: 'Գեղեցկության սրահներ, սպա և էսթետիկ կոսմետոլոգիա',
    },
    description: {
      en: 'Hair, nails, laser and aesthetic procedures, massage and spa rituals.',
      hy: 'Վարսահարդարում, մատնահարդարում, լազերային և էսթետիկ պրոցեդուրաներ, մերսում և սպա։',
    },
  },
  {
    key: 'hospitality',
    promptKey: 'hospitality_prompt',
    industryKeys: ['hotel', 'guesthouse_resort'],
    name: { en: 'Hotels & Resorts', hy: 'Հյուրանոցներ և հանգստյան գոտիներ' },
    description: {
      en: 'Room and cottage stays with check-in rules, meals and amenities.',
      hy: 'Համարների և տնակների ամրագրում՝ մուտքի կանոններով, սնունդով և հարմարություններով։',
    },
  },
  {
    key: 'restaurant_cafe',
    promptKey: 'restaurant_cafe_prompt',
    industryKeys: ['restaurant', 'cafe_lounge'],
    name: { en: 'Restaurants & Cafes', hy: 'Ռեստորաններ և սրճարաններ' },
    description: {
      en: 'Table reservations, events, menu questions and delivery.',
      hy: 'Սեղանների ամրագրում, միջոցառումներ, ճաշացանկի հարցեր և առաքում։',
    },
  },
  {
    key: 'sports_fitness',
    promptKey: 'sports_fitness_prompt',
    industryKeys: ['golf_sports_courts', 'gym_fitness'],
    name: { en: 'Sports, Golf & Fitness', hy: 'Սպորտ, գոլֆ և ֆիթնես' },
    description: {
      en: 'Court and simulator bookings, trial sessions, coaching and memberships.',
      hy: 'Կորտերի և սիմուլյատորների ամրագրում, փորձնական պարապմունքներ, մարզիչներ և աբոնեմենտներ։',
    },
  },
  {
    key: 'entertainment_kids',
    promptKey: 'entertainment_center_prompt',
    industryKeys: ['entertainment_gaming', 'kids_party_center'],
    name: { en: 'Entertainment & Kids Centers', hy: 'Ժամանցի և մանկական կենտրոններ' },
    description: {
      en: 'Gaming rooms, quests and kids parties with packages and group sizes.',
      hy: 'Խաղասրահներ, քվեստներ և մանկական տոներ՝ փաթեթներով և խմբի չափերով։',
    },
  },
  {
    key: 'auto_service',
    promptKey: 'auto_service_detailing_prompt',
    industryKeys: ['auto_repair_service', 'auto_detailing_wrap'],
    name: { en: 'Auto Service & Detailing', hy: 'Ավտոսպասարկում և դեթեյլինգ' },
    description: {
      en: 'Diagnostics, repairs, detailing, coatings and wraps with vehicle qualification.',
      hy: 'Ախտորոշում, վերանորոգում, դեթեյլինգ, ծածկույթներ և փաթեթավորում՝ մեքենայի տվյալների ճշտմամբ։',
    },
  },
];
