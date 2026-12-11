import type { LanguageCode } from '@stratosfera/shared';

/** Localized Smart Follow-Up text (sent once per unbooked price / availability inquiry). */
export function followUpText(locale: LanguageCode, businessName: string): string {
  switch (locale) {
    case 'hy':
      return `Բարև Ձեզ 😊 Տեսա, որ հետաքրքրվել էիք ${businessName}-ի ծառայություններով։ Եթե հարմար է, կարող եմ հենց հիմա Ձեզ համար ազատ ժամ գտնել և ամրագրել։ Ո՞ր օրն է Ձեզ հարմար։`;
    case 'ru':
      return `Здравствуйте 😊 Вы интересовались услугами ${businessName}. Если удобно, я могу прямо сейчас подобрать и забронировать для вас свободное время. Какой день вам подходит?`;
    case 'en':
      return `Hi 😊 You asked about ${businessName}'s services earlier. If it suits you, I can find and book a free slot for you right now. Which day works best?`;
  }
}

/** Localized Review Booster text (satisfaction check + review link). */
export function reviewText(locale: LanguageCode, businessName: string, reviewUrl: string): string {
  switch (locale) {
    case 'hy':
      return `Շնորհակալություն, որ այսօր այցելեցիք ${businessName} 🙏 Ինչպե՞ս անցավ ամեն ինչ։ Եթե գոհ եք մնացել, Ձեր կարճ կարծիքը մեզ համար շատ կարևոր է՝ ${reviewUrl}`;
    case 'ru':
      return `Спасибо, что посетили ${businessName} сегодня 🙏 Как вам всё понравилось? Если остались довольны, короткий отзыв очень поможет нам: ${reviewUrl}`;
    case 'en':
      return `Thank you for visiting ${businessName} today 🙏 How was everything? If you enjoyed it, a short review would mean a lot to us: ${reviewUrl}`;
  }
}
