import { z } from 'zod';

export const ONBOARDING_LOCALES = ['en', 'hy'] as const;
export const OnboardingLocaleSchema = z.enum(ONBOARDING_LOCALES);
export type OnboardingLocale = z.infer<typeof OnboardingLocaleSchema>;

export const ONBOARDING_STEPS = [1, 2, 3, 4] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

/** `data-tour` spotlight targets, one per concierge step. */
export const ONBOARDING_TOUR_TARGETS = ['url-import', 'calendar', 'tone-chat', 'channels'] as const;
export type OnboardingTourTarget = (typeof ONBOARDING_TOUR_TARGETS)[number];

export const OnboardingStatusSchema = z.object({
  completed: z.boolean(),
  completedAt: z.string().nullable(),
});
export type OnboardingStatus = z.infer<typeof OnboardingStatusSchema>;

export const OnboardingAudioParamsSchema = z.object({
  locale: OnboardingLocaleSchema,
  step: z.union([z.literal('1'), z.literal('2'), z.literal('3'), z.literal('4')]),
});
export type OnboardingAudioParams = z.infer<typeof OnboardingAudioParamsSchema>;

/** Bumped when the narration changes, so cached TTS audio is regenerated. */
export const ONBOARDING_SCRIPT_VERSION = 'v1';

export interface OnboardingScriptStep {
  title: string;
  /** Spoken narration, also shown as the on-screen caption. */
  narration: string;
}

/**
 * Single source of the concierge narration: the API synthesizes it once per
 * (provider, locale, step) and the web shows the same text as captions.
 */
export const ONBOARDING_SCRIPTS: Readonly<
  Record<OnboardingLocale, Readonly<Record<'1' | '2' | '3' | '4', OnboardingScriptStep>>>
> = {
  en: {
    '1': {
      title: 'Welcome to Stratosfera',
      narration:
        "Welcome! I'm your AI administrator, and I'm glad you're here. I answer your customers 24/7, even at night and on weekends, so no lead is lost. Every day and every week I'll send you a short summary of the revenue I bring in, and the platform keeps evolving with new features. Let's start: paste your website link or upload your price list, and I'll learn your business in a minute.",
    },
    '2': {
      title: 'Connect Google Calendar',
      narration:
        "Next, connect your Google Calendar. I'll book clients in real time in one of three modes: by the hour, by table, or for multi-day stays. And I'll never double-book a slot.",
    },
    '3': {
      title: 'Pick your tone and test me',
      narration:
        'Now choose how I should sound, friendly, formal or warm, and the voice I reply with. Then try me right away in the Live Test Chat: ask a price, send a photo or a voice note.',
    },
    '4': {
      title: 'Connect channels, and a small favor',
      narration:
        "Finally, connect Instagram and WhatsApp, so I can reply to your customers where they already write. And one small, friendly request: if you like Stratosfera, recommend it to fellow business owners. Thank you in advance, and I promise I won't ask again whether you shared it!",
    },
  },
  hy: {
    '1': {
      title: 'Բարի գալուստ Stratosfera',
      narration:
        'Բարի գալուստ։ Ես Ձեր AI ադմինիստրատորն եմ և ուրախ եմ, որ այստեղ եք։ Ես պատասխանում եմ Ձեր հաճախորդներին 24/7՝ նաև գիշերը և հանգստյան օրերին, որպեսզի ոչ մի հայտ չկորչի։ Ամեն օր և ամեն շաբաթ Ձեզ կուղարկեմ իմ բերած եկամտի կարճ ամփոփումը, իսկ հարթակն անընդհատ զարգանում է նոր հնարավորություններով։ Սկսենք՝ տեղադրեք Ձեր կայքի հղումը կամ վերբեռնեք գնացուցակը, և ես մեկ րոպեում կծանոթանամ Ձեր բիզնեսին։',
    },
    '2': {
      title: 'Միացրեք Google Calendar-ը',
      narration:
        'Այնուհետև միացրեք Ձեր Google Calendar-ը։ Ես իրական ժամանակում կամրագրեմ հաճախորդներին երեք ռեժիմներից մեկով՝ ժամային, սեղանների կամ բազմօրյա, և երբեք նույն ժամը երկու անգամ չեմ ամրագրի։',
    },
    '3': {
      title: 'Ընտրեք ոճը և փորձարկեք ինձ',
      narration:
        'Հիմա ընտրեք, թե ինչպես պետք է հնչեմ՝ ընկերական, պաշտոնական կամ ջերմ, և այն ձայնը, որով կպատասխանեմ։ Ապա անմիջապես փորձարկեք ինձ Live Test Chat-ում՝ հարցրեք գին, ուղարկեք լուսանկար կամ ձայնային հաղորդագրություն։',
    },
    '4': {
      title: 'Միացրեք ալիքները, և մի փոքր խնդրանք',
      narration:
        'Վերջում միացրեք Instagram-ը և WhatsApp-ը, որպեսզի պատասխանեմ Ձեր հաճախորդներին այնտեղ, որտեղ նրանք արդեն գրում են։ Եվ մի փոքր, ընկերական խնդրանք․ եթե Stratosfera-ն Ձեզ դուր է գալիս, խորհուրդ տվեք այն Ձեր գործընկեր բիզնեսի սեփականատերերին։ Նախապես շնորհակալություն, և խոստանում եմ՝ այլևս չեմ հարցնի՝ արդյոք կիսվել եք։',
    },
  },
};
