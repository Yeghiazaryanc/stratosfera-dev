import { CLOSED, FREE, UNSET, amd, fact, kb, open, promo, section, week } from '../authoring';
import type { SubTemplate } from '../schema';

/** Category 1 — Medical Clinics & Dentistry (starter copy; replace with the client's final copy). */

const MEDICAL: SubTemplate = {
  key: 'medical',
  category: 'medical_dental',
  toneOfVoice: 'formal',
  businessHours: week(open('09:00', '19:00'), open('10:00', '16:00'), CLOSED),
  visionEnabled: true,
  addendum: [
    'If the customer shares lab results or a photo of a document, do not interpret it; offer a doctor consultation and hand off for review.',
  ],
  locales: {
    en: {
      name: 'Medical Clinic',
      description: 'General practice and specialist consultations, check-ups and lab tests.',
      personaName: 'Anna',
      greeting: 'Hello! I am Anna, the clinic administrator. How can I help you today?',
      fallbackMessage:
        'Thank you for your message. A member of our medical team will reply shortly.',
      services: [
        {
          name: 'General practitioner consultation',
          description: 'Initial examination, history and a treatment plan.',
          durationMinutes: 30,
          price: amd(10000),
        },
        {
          name: 'Specialist consultation',
          description: 'Cardiologist, endocrinologist or neurologist appointment.',
          durationMinutes: 40,
          price: UNSET,
        },
        {
          name: 'Annual check-up',
          description: 'Examination, ECG and basic blood tests.',
          durationMinutes: 60,
          price: amd(35000),
        },
        {
          name: 'Follow-up visit',
          description: 'Review of test results within 14 days of the first visit.',
          durationMinutes: 20,
          price: FREE,
        },
      ],
      kb: kb(
        section('about', 'About the clinic', [
          fact('about-name', 'Clinic name: [Clinic Name]'),
          fact('about-location', 'We are located in [City/Area], [Insert full address].'),
          fact(
            'about-doctors',
            'Our doctors: [Specialty, years of experience] — [Insert doctor names].',
          ),
          fact('about-parking', 'Parking: [e.g., free parking in the courtyard]'),
        ]),
        section('visit', 'Preparing for your visit', [
          fact(
            'visit-docs',
            'Please bring your ID and any previous test results or discharge summaries.',
          ),
          fact(
            'visit-blood',
            'For blood tests, come on an empty stomach: no food for 8–12 hours, water is allowed.',
          ),
          fact(
            'visit-late',
            'If you are more than 15 minutes late, we may need to move your appointment.',
          ),
        ]),
        section('prices', 'Prices and payment', [
          fact('prices-followup', 'Follow-up visit within 14 days: Free (or $[Price])'),
          fact('prices-home', 'Doctor home visit: $[Price]'),
          fact('prices-pay', 'Payment by cash or card at the reception.'),
          promo('promo-checkup', 'This month: 15% off the annual check-up for new patients.'),
        ]),
      ),
    },
    hy: {
      name: 'Բժշկական կլինիկա',
      description:
        'Ընդհանուր և նեղ մասնագետների խորհրդատվություններ, հետազոտություններ և անալիզներ։',
      personaName: 'Աննա',
      greeting: 'Բարև Ձեզ։ Ես Աննան եմ՝ կլինիկայի ադմինիստրատորը։ Ինչո՞վ կարող եմ օգնել։',
      fallbackMessage:
        'Շնորհակալություն հաղորդագրության համար։ Մեր բժշկական թիմը շուտով կպատասխանի։',
      services: [
        {
          name: 'Թերապևտի խորհրդատվություն',
          description: 'Առաջնային զննում, անամնեզ և բուժման պլան։',
          durationMinutes: 30,
          price: amd(10000),
        },
        {
          name: 'Նեղ մասնագետի խորհրդատվություն',
          description: 'Սրտաբան, էնդոկրինոլոգ կամ նյարդաբան։',
          durationMinutes: 40,
          price: UNSET,
        },
        {
          name: 'Տարեկան հետազոտություն',
          description: 'Զննում, ԷՍԳ և հիմնական արյան անալիզներ։',
          durationMinutes: 60,
          price: amd(35000),
        },
        {
          name: 'Կրկնակի այց',
          description: 'Անալիզների արդյունքների քննարկում առաջին այցից հետո 14 օրվա ընթացքում։',
          durationMinutes: 20,
          price: FREE,
        },
      ],
      kb: kb(
        section('about', 'Կլինիկայի մասին', [
          fact('about-name', 'Կլինիկայի անվանումը՝ [Կլինիկայի Անվանում]'),
          fact(
            'about-location',
            'Մենք գտնվում ենք [Քաղաքի/թաղամասի անուն], [Նշել ամբողջական հասցեն]։',
          ),
          fact(
            'about-doctors',
            'Մեր բժիշկները՝ [Մասնագիտացում, աշխատանքային փորձ] — [Նշել բժիշկների անունները]։',
          ),
          fact('about-parking', 'Կայանատեղի՝ [օրինակ՝ անվճար կայանատեղի բակում]'),
        ]),
        section('visit', 'Այցի նախապատրաստում', [
          fact(
            'visit-docs',
            'Խնդրում ենք վերցնել անձը հաստատող փաստաթուղթ և նախորդ հետազոտությունների արդյունքները։',
          ),
          fact(
            'visit-blood',
            'Արյան անալիզի համար եկեք քաղցած՝ 8–12 ժամ առանց սննդի, ջուրը թույլատրվում է։',
          ),
          fact(
            'visit-late',
            'Եթե ուշանում եք 15 րոպեից ավելի, հնարավոր է՝ ստիպված լինենք տեղափոխել Ձեր այցը։',
          ),
        ]),
        section('prices', 'Գներ և վճարում', [
          fact('prices-followup', 'Կրկնակի այց 14 օրվա ընթացքում՝ Անվճար (կամ [Գին] դրամ)'),
          fact('prices-home', 'Բժշկի այց տուն՝ [Գին] դրամ'),
          fact('prices-pay', 'Վճարումը՝ կանխիկ կամ քարտով, ընդունարանում։'),
          promo(
            'promo-checkup',
            'Այս ամիս նոր պացիենտների համար տարեկան հետազոտությունը 15% զեղչով։',
          ),
        ]),
      ),
    },
  },
};

const DENTAL: SubTemplate = {
  key: 'dental',
  category: 'medical_dental',
  toneOfVoice: 'friendly_professional',
  businessHours: week(open('10:00', '20:00'), open('10:00', '17:00'), CLOSED),
  visionEnabled: true,
  addendum: [
    'For implants, braces or veneers, book a consultation first; the final treatment price is set by the doctor after the examination and X-ray.',
  ],
  locales: {
    en: {
      name: 'Dental Clinic',
      description: 'Check-ups, cleaning, fillings, whitening and implant consultations.',
      personaName: 'Mari',
      greeting: 'Hi! I am Mari from the dental clinic 🦷 Would you like to book a visit?',
      fallbackMessage: 'Thank you! Our administrator will reply shortly to confirm the details.',
      services: [
        {
          name: 'Dental check-up and consultation',
          description: 'Examination and a treatment plan.',
          durationMinutes: 30,
          price: FREE,
        },
        {
          name: 'Professional cleaning',
          description: 'Ultrasonic scaling, Air Flow and polishing.',
          durationMinutes: 60,
          price: amd(20000),
        },
        {
          name: 'Composite filling',
          description: 'Light-cured filling, one surface.',
          durationMinutes: 60,
          price: amd(25000),
        },
        {
          name: 'Teeth whitening',
          description: 'In-office whitening session.',
          durationMinutes: 90,
          price: UNSET,
        },
        {
          name: 'Implant consultation',
          description: 'Examination, X-ray review and implant plan.',
          durationMinutes: 40,
          price: UNSET,
        },
      ],
      kb: kb(
        section('about', 'About the clinic', [
          fact('about-name', 'Clinic name: [Clinic Name]'),
          fact('about-location', 'Address: [Insert address], [City/Area].'),
          fact('about-team', 'Our dentists: [Specialty, years of experience].'),
        ]),
        section('care', 'Before and after treatment', [
          fact(
            'care-xray',
            'Bring any recent dental X-rays; if needed, we take a panoramic X-ray on site.',
          ),
          fact(
            'care-food',
            'After a filling, avoid eating for 2 hours and avoid very hot or cold drinks for 24 hours.',
          ),
          fact(
            'care-whitening',
            'After whitening, avoid coffee, tea, red wine and smoking for 48 hours.',
          ),
        ]),
        section('prices', 'Prices and payment', [
          fact('prices-consult', 'First consultation: Free (or $[Price])'),
          fact('prices-xray', 'Panoramic X-ray: $[Price]'),
          fact(
            'prices-installments',
            'Installment plans: [Optional: describe your installment terms]',
          ),
          promo('promo-cleaning', 'Bring a friend: both of you get 10% off professional cleaning.'),
        ]),
      ),
    },
    hy: {
      name: 'Ստոմատոլոգիական կլինիկա',
      description: 'Զննում, մաքրում, պլոմբավորում, սպիտակեցում և իմպլանտների խորհրդատվություն։',
      personaName: 'Մարի',
      greeting: 'Բարև Ձեզ։ Ես Մարին եմ ստոմատոլոգիական կլինիկայից 🦷 Ցանկանո՞ւմ եք գրանցվել։',
      fallbackMessage:
        'Շնորհակալություն։ Մեր ադմինիստրատորը շուտով կպատասխանի՝ մանրամասները հաստատելու համար։',
      services: [
        {
          name: 'Ստոմատոլոգիական զննում և խորհրդատվություն',
          description: 'Զննում և բուժման պլան։',
          durationMinutes: 30,
          price: FREE,
        },
        {
          name: 'Պրոֆեսիոնալ մաքրում',
          description: 'Ուլտրաձայնային մաքրում, Air Flow և փայլեցում։',
          durationMinutes: 60,
          price: amd(20000),
        },
        {
          name: 'Կոմպոզիտային պլոմբ',
          description: 'Լուսային պլոմբ, մեկ մակերես։',
          durationMinutes: 60,
          price: amd(25000),
        },
        {
          name: 'Ատամների սպիտակեցում',
          description: 'Կլինիկայում սպիտակեցման սեանս։',
          durationMinutes: 90,
          price: UNSET,
        },
        {
          name: 'Իմպլանտի խորհրդատվություն',
          description: 'Զննում, ռենտգենի քննարկում և իմպլանտացիայի պլան։',
          durationMinutes: 40,
          price: UNSET,
        },
      ],
      kb: kb(
        section('about', 'Կլինիկայի մասին', [
          fact('about-name', 'Կլինիկայի անվանումը՝ [Կլինիկայի Անվանում]'),
          fact('about-location', 'Հասցեն՝ [Նշել հասցեն], [Քաղաքի/թաղամասի անուն]։'),
          fact('about-team', 'Մեր ստոմատոլոգները՝ [Մասնագիտացում, աշխատանքային փորձ]։'),
        ]),
        section('care', 'Բուժումից առաջ և հետո', [
          fact(
            'care-xray',
            'Վերցրեք վերջին ռենտգեն նկարները, անհրաժեշտության դեպքում պանորամային նկարը կանենք տեղում։',
          ),
          fact(
            'care-food',
            'Պլոմբավորումից հետո 2 ժամ մի կերեք և 24 ժամ խուսափեք շատ տաք կամ սառը ըմպելիքներից։',
          ),
          fact(
            'care-whitening',
            'Սպիտակեցումից հետո 48 ժամ խուսափեք սուրճից, թեյից, կարմիր գինուց և ծխելուց։',
          ),
        ]),
        section('prices', 'Գներ և վճարում', [
          fact('prices-consult', 'Առաջին խորհրդատվություն՝ Անվճար (կամ [Գին] դրամ)'),
          fact('prices-xray', 'Պանորամային ռենտգեն՝ [Գին] դրամ'),
          fact(
            'prices-installments',
            'Ապառիկ վճարում՝ [Ոչ պարտադիր՝ նկարագրեք ապառիկի պայմանները]',
          ),
          promo(
            'promo-cleaning',
            'Բերեք ընկերոջը՝ երկուսդ էլ կստանաք 10% զեղչ պրոֆեսիոնալ մաքրման համար։',
          ),
        ]),
      ),
    },
  },
};

export const MEDICAL_DENTAL_TEMPLATES: readonly SubTemplate[] = [MEDICAL, DENTAL];
