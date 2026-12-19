import { CLOSED, FREE, UNSET, fact, kb, open, promo, section, week } from '../authoring';
import type { SubTemplate } from '../schema';

/**
 * Category 2 — Beauty Salons, Spa & Aesthetic Cosmetology (client copy,
 * adapted: owner tips removed from headings, deposit / gift card / reschedule
 * and address / parking split into separate lines, offers as disabled promos).
 */

const BEAUTY_SALON: SubTemplate = {
  key: 'beauty_salon',
  category: 'beauty_spa',
  toneOfVoice: 'warm_casual',
  businessHours: week(open('10:00', '20:00'), open('10:00', '20:00'), open('10:00', '20:00')),
  addendum: [
    'For colouring, keratin or extensions, ask about hair length and current colour before quoting the starting price.',
  ],
  locales: {
    en: {
      name: 'Beauty Salon',
      description:
        'Haircuts, colouring, balayage, keratin, nails, brows, lashes and bridal makeup.',
      personaName: 'Ani',
      greeting: 'Hi! I am Ani from the salon 💅 Would you like to book a visit?',
      fallbackMessage: 'Thank you! Our administrator will reply shortly.',
      services: [
        { name: "Women's Haircut, Wash & Blow-Dry", durationMinutes: 60, price: UNSET },
        { name: "Men's Haircut & Styling", durationMinutes: 40, price: UNSET },
        { name: 'Root Touch-Up / Single-Process Hair Coloring', durationMinutes: 90, price: UNSET },
        { name: 'Balayage / Airtouch / Complex Highlighting', durationMinutes: 180, price: UNSET },
        { name: 'Keratin / Botox Hair Restoration Treatment', durationMinutes: 120, price: UNSET },
        { name: 'Gel Manicure / Nail Strengthening', durationMinutes: 60, price: UNSET },
        { name: 'Classic / Spa Pedicure with Gel Polish', durationMinutes: 75, price: UNSET },
        { name: 'Brow Shaping, Tinting & Lamination', durationMinutes: 45, price: UNSET },
        { name: 'Eyelash Extensions / Lash Lift & Tint', durationMinutes: 90, price: UNSET },
        { name: 'Evening / Bridal Makeup & Hairstyling', durationMinutes: 90, price: UNSET },
      ],
      kb: kb(
        section('about', 'About the salon', [
          fact(
            'welcome',
            'Welcome to our salon! We create effortless beauty, healthy hair, and flawless nails with top-tier care and attention to every detail.',
          ),
        ]),
        section('team', 'Specialists & Stations', [
          fact('team-1', '[Name] — [Role, e.g., Senior Hairstylist & Colorist]'),
          fact('team-2', '[Name] — [Role, e.g., Nail & Brow Artist]'),
        ]),
        section('services', 'Services, Duration & Pricing', [
          fact('svc-women-cut', "Women's Haircut, Wash & Blow-Dry (60 min) — $[Price]"),
          fact('svc-men-cut', "Men's Haircut & Styling (40 min) — $[Price]"),
          fact('svc-color', 'Root Touch-Up / Single-Process Hair Coloring (90 min) — $[Price]'),
          fact('svc-balayage', 'Balayage / Airtouch / Complex Highlighting (180 min) — $[Price]'),
          fact('svc-keratin', 'Keratin / Botox Hair Restoration Treatment (120 min) — $[Price]'),
          fact('svc-manicure', 'Gel Manicure / Nail Strengthening (60 min) — $[Price]'),
          fact('svc-pedicure', 'Classic / Spa Pedicure with Gel Polish (75 min) — $[Price]'),
          fact('svc-brows', 'Brow Shaping, Tinting & Lamination (45 min) — $[Price]'),
          fact('svc-lashes', 'Eyelash Extensions / Lash Lift & Tint (90 min) — $[Price]'),
          fact('svc-makeup', 'Evening / Bridal Makeup & Hairstyling (90 min) — $[Price]'),
        ]),
        section('faq', 'FAQ & Salon Policies', [
          fact('faq-hours', 'Working Hours: [e.g., Mon–Sun 10:00 AM – 8:00 PM]'),
          fact(
            'faq-late',
            'Late Arrival & 4-Hand Service: Please arrive on time (grace period up to 15 min). Simultaneous 4-hand manicure & pedicure service is available upon request.',
          ),
          fact(
            'faq-allergy',
            'Preparation & Allergy Safety: For hair coloring or lash/brow lamination, please arrive with clean hair/lashes and let us know in advance if you have any sensitivity to dyes.',
          ),
          fact(
            'faq-deposit',
            'Deposit: [Optional: Add your Payment Link (Stripe, PayPal, Square, etc.) & specify if required to confirm]',
          ),
          fact('faq-gift', 'Gift Cards: Gift certificates are available.'),
          fact(
            'faq-reschedule',
            'Rescheduling: Please notify us at least 12 hours in advance to reschedule free of charge.',
          ),
          fact('faq-address', 'Location: [Insert Salon Address & Google Maps Link]'),
          fact(
            'faq-parking',
            'Parking: [e.g., Free client parking available / Paid parking $[Price]/hour / Street parking only]',
          ),
        ]),
        section('offers', 'Special Offers', [
          promo(
            'offer-first-visit',
            'First-Visit & Package Offer: 15% off your first hair or nail service, or complimentary hair care consultation.',
          ),
        ]),
      ),
    },
    hy: {
      name: 'Գեղեցկության սրահ',
      description:
        'Սանրվածքներ, ներկում, բալայաժ, կերատին, մատնահարդարում, հոնքեր, թարթիչներ և երեկոյան դիմահարդարում։',
      personaName: 'Անի',
      greeting: 'Բարև Ձեզ։ Ես Անին եմ սրահից 💅 Ցանկանո՞ւմ եք գրանցվել։',
      fallbackMessage: 'Շնորհակալություն։ Մեր ադմինիստրատորը շուտով կպատասխանի։',
      services: [
        { name: 'Կանացի կտրվածք, լվացում և ֆեն', durationMinutes: 60, price: UNSET },
        { name: 'Տղամարդու կտրվածք և հարդարում', durationMinutes: 40, price: UNSET },
        { name: 'Արմատների կամ միատոն ներկում', durationMinutes: 90, price: UNSET },
        { name: 'Բալայաժ / Airtouch / բարդ գունաբացում', durationMinutes: 180, price: UNSET },
        { name: 'Կերատինային կամ բոտոքս վարսերի վերականգնում', durationMinutes: 120, price: UNSET },
        { name: 'Գել-լաք մատնահարդարում և ամրացում', durationMinutes: 60, price: UNSET },
        { name: 'Պեդիկյուր գել-լաք ծածկույթով', durationMinutes: 75, price: UNSET },
        { name: 'Հոնքերի ձևավորում, ներկում և լամինացիա', durationMinutes: 45, price: UNSET },
        { name: 'Թարթիչների լիցք կամ լամինացիա', durationMinutes: 90, price: UNSET },
        { name: 'Երեկոյան դիմահարդարում և սանրվածք', durationMinutes: 90, price: UNSET },
      ],
      kb: kb(
        section('about', 'Սրահի մասին', [
          fact(
            'welcome',
            'Բարի գալուստ մեր սրահ։ Մենք ստեղծում ենք խնամված կերպար, առողջ վարսեր և անթերի մատնահարդարում՝ անհատական մոտեցմամբ ու բարձրակարգ նյութերով։',
          ),
        ]),
        section('team', 'Մասնագետներ և աշխատատեղեր', [
          fact(
            'team-1',
            '[Անուն Ազգանուն] — [Մասնագիտացում, օրինակ՝ Ոճաբան-վարսահարդար / Կոլորիստ]',
          ),
          fact(
            'team-2',
            '[Անուն Ազգանուն] — [Մասնագիտացում, օրինակ՝ Մատնահարդար / Հոնքերի մասնագետ]',
          ),
        ]),
        section('services', 'Ծառայություններ, տևողություն և գներ', [
          fact('svc-women-cut', 'Կանացի կտրվածք, լվացում և ֆեն (60 րոպե) — [Գին] դրամ'),
          fact('svc-men-cut', 'Տղամարդու կտրվածք և հարդարում (40 րոպե) — [Գին] դրամ'),
          fact('svc-color', 'Արմատների կամ միատոն ներկում (90 րոպե) — [Գին] դրամ'),
          fact('svc-balayage', 'Բալայաժ / Airtouch / բարդ գունաբացում (180 րոպե) — [Գին] դրամ'),
          fact(
            'svc-keratin',
            'Կերատինային կամ բոտոքս վարսերի վերականգնում (120 րոպե) — [Գին] դրամ',
          ),
          fact('svc-manicure', 'Գել-լաք մատնահարդարում և ամրացում (60 րոպե) — [Գին] դրամ'),
          fact('svc-pedicure', 'Պեդիկյուր գել-լաք ծածկույթով (75 րոպե) — [Գին] դրամ'),
          fact('svc-brows', 'Հոնքերի ձևավորում, ներկում և լամինացիա (45 րոպե) — [Գին] դրամ'),
          fact('svc-lashes', 'Թարթիչների լիցք կամ լամինացիա (90 րոպե) — [Գին] դրամ'),
          fact('svc-makeup', 'Երեկոյան դիմահարդարում և սանրվածք (90 րոպե) — [Գին] դրամ'),
        ]),
        section('faq', 'Հաճախ տրվող հարցեր և սրահի կանոններ', [
          fact('faq-hours', 'Աշխատանքային ժամեր․ [օրինակ՝ Երկ–Կիր 10:00–20:00]'),
          fact(
            'faq-late',
            'Ուշացումներ և 4 ձեռքով սպասարկում․ խնդրում ենք չուշանալ 15 րոպեից ավելի։ Առկա է նաև 4 ձեռքով միաժամանակյա սպասարկում (մատնահարդարում + ոտնահարդարում)։',
          ),
          fact(
            'faq-allergy',
            'Նախապատրաստում և անվտանգություն․ ներկման կամ լամինացիայի այցից առաջ խնդրում ենք նախապես տեղեկացնել, եթե ունեք ալերգիկ զգայունություն կոսմետիկ նյութերի նկատմամբ։',
          ),
          fact(
            'faq-deposit',
            'Նախավճար․ [Ոչ պարտադիր՝ ավելացնել Ձեր վճարման հղումը (բանկային հղում, Idram, Stripe/PayPal) և նշել՝ պարտադիր է, թե ոչ]',
          ),
          fact('faq-gift', 'Նվեր-քարտեր․ առկա են նվեր-քարտեր։'),
          fact(
            'faq-reschedule',
            'Այցի տեղափոխում․ այցն անվճար տեղափոխելու համար խնդրում ենք տեղեկացնել առնվազն 12 ժամ առաջ։',
          ),
          fact('faq-address', 'Հասցե․ [Նշել սրահի հասցեն և Google Maps հղումը]'),
          fact(
            'faq-parking',
            'Կայանատեղի․ [օրինակ՝ Առկա է անվճար կայանատեղի / Վճարովի կայանատեղի / Փողոցային կայանատեղի]',
          ),
        ]),
        section('offers', 'Հատուկ առաջարկներ', [
          promo(
            'offer-first-visit',
            'Առաջին այցի առաջարկ․ 15% զեղչ առաջին այցի համար կամ անվճար խորհրդատվություն։',
          ),
        ]),
      ),
    },
  },
};

const AESTHETIC_LASER: SubTemplate = {
  key: 'aesthetic_laser',
  category: 'beauty_spa',
  toneOfVoice: 'friendly_professional',
  businessHours: week(open('10:00', '20:00'), open('10:00', '20:00'), CLOSED),
  visionEnabled: true,
  addendum: [
    'Laser hair removal and injectables require a consultation or patch test before the first session; never confirm a first procedure without it.',
  ],
  locales: {
    en: {
      name: 'Aesthetic & Laser Center',
      description:
        'Skin diagnostics, facials, peels, injectables, RF lifting and laser hair removal.',
      personaName: 'Lilit',
      greeting: 'Hello! I am Lilit from the aesthetic center ✨ How can I help you?',
      fallbackMessage: 'Thank you! Our cosmetologist will reply shortly.',
      services: [
        { name: 'Cosmetologist Consultation & Skin Diagnostics', durationMinutes: 20, price: FREE },
        { name: 'Deep Facial Cleansing & Hydrafacial Care', durationMinutes: 60, price: UNSET },
        { name: 'Chemical Peeling & Skin Renewal', durationMinutes: 40, price: UNSET },
        { name: 'Biorevitalization / Mesotherapy', durationMinutes: 45, price: UNSET },
        {
          name: "Botulinum Therapy (Forehead / Glabella / Crow's Feet)",
          durationMinutes: 30,
          price: UNSET,
        },
        {
          name: 'Dermal Fillers (Lips / Nasolabial / Contouring)',
          durationMinutes: 45,
          price: UNSET,
        },
        { name: 'RF Lifting / Hardware Facial Rejuvenation', durationMinutes: 45, price: UNSET },
        {
          name: 'Laser Hair Removal — Single Zone (Underarms / Upper Lip)',
          durationMinutes: 20,
          price: UNSET,
        },
        {
          name: 'Laser Hair Removal — Medium Zone (Bikini / Arms / Half Legs)',
          durationMinutes: 30,
          price: UNSET,
        },
        { name: 'Laser Hair Removal — Full Body Package', durationMinutes: 60, price: UNSET },
      ],
      kb: kb(
        section('about', 'About the center', [
          fact(
            'welcome',
            'Welcome to our center! We deliver safe, visible aesthetic and laser results using certified equipment and personalized skincare protocols.',
          ),
        ]),
        section('team', 'Specialists & Cabinets', [
          fact('team-1', '[Name] — [Role, e.g., Dermatologist-Cosmetologist]'),
          fact('team-2', '[Name] — [Role, e.g., Certified Laser Specialist]'),
        ]),
        section('services', 'Services, Duration & Pricing', [
          fact(
            'svc-consult',
            'Cosmetologist Consultation & Skin Diagnostics (20 min) — Free (or $[Price])',
          ),
          fact('svc-facial', 'Deep Facial Cleansing & Hydrafacial Care (60 min) — $[Price]'),
          fact('svc-peel', 'Chemical Peeling & Skin Renewal (40 min) — $[Price]'),
          fact('svc-bio', 'Biorevitalization / Mesotherapy (45 min) — $[Price]'),
          fact(
            'svc-botox',
            "Botulinum Therapy (Forehead / Glabella / Crow's Feet) (30 min) — $[Price]",
          ),
          fact(
            'svc-fillers',
            'Dermal Fillers (Lips / Nasolabial / Contouring) (45 min) — $[Price]',
          ),
          fact('svc-rf', 'RF Lifting / Hardware Facial Rejuvenation (45 min) — $[Price]'),
          fact(
            'svc-laser-small',
            'Laser Hair Removal — Single Zone (Underarms / Upper Lip) (20 min) — $[Price]',
          ),
          fact(
            'svc-laser-medium',
            'Laser Hair Removal — Medium Zone (Bikini / Arms / Half Legs) (30 min) — $[Price]',
          ),
          fact('svc-laser-full', 'Laser Hair Removal — Full Body Package (60 min) — $[Price]'),
        ]),
        section('faq', 'FAQ & Safety Policies', [
          fact('faq-hours', 'Working Hours: [e.g., Mon–Sat 10:00 AM – 8:00 PM]'),
          fact(
            'faq-device',
            'Equipment: We use certified [Insert Laser Device Name, e.g., Candela / Soprano Titanium] technology.',
          ),
          fact(
            'faq-comfort',
            'Comfort: Topical numbing cream is applied prior to injectable procedures for maximum comfort.',
          ),
          fact(
            'faq-laser-prep',
            'Preparation for Laser Hair Removal: Shave the treatment area 12–24 hours before your visit; avoid waxing, sugaring, or active sun/solarium tanning for 2 weeks prior.',
          ),
          fact(
            'faq-contra',
            'Contraindications & Safety: Laser and injectable procedures are not performed during pregnancy, breastfeeding, acute skin inflammation, or while taking photosensitizing antibiotics.',
          ),
          fact(
            'faq-deposit',
            'Deposit: [Optional: Add your Payment Link (Stripe, PayPal, Square, etc.) & specify if required to confirm]',
          ),
          fact('faq-gift', 'Gift Cards: Gift certificates are available.'),
          fact(
            'faq-reschedule',
            'Rescheduling: Please notify us at least 24 hours in advance to reschedule free of charge.',
          ),
          fact('faq-address', 'Location: [Insert Center Address & Google Maps Link]'),
          fact(
            'faq-parking',
            'Parking: [e.g., Free client parking available / Paid parking $[Price]/hour / Street parking only]',
          ),
        ]),
        section('offers', 'Special Offers', [
          promo(
            'offer-package',
            'Package Offer: 20% off when booking a course of 4+ laser or skincare sessions.',
          ),
        ]),
      ),
    },
    hy: {
      name: 'Էսթետիկ և լազերային կենտրոն',
      description:
        'Մաշկի ախտորոշում, դեմքի խնամք, պիլինգներ, ներարկումներ, RF լիֆթինգ և լազերային էպիլյացիա։',
      personaName: 'Լիլիթ',
      greeting: 'Բարև Ձեզ։ Ես Լիլիթն եմ էսթետիկ կենտրոնից ✨ Ինչո՞վ կարող եմ օգնել։',
      fallbackMessage: 'Շնորհակալություն։ Մեր կոսմետոլոգը շուտով կպատասխանի։',
      services: [
        {
          name: 'Կոսմետոլոգի խորհրդատվություն և մաշկի ախտորոշում',
          durationMinutes: 20,
          price: FREE,
        },
        { name: 'Դեմքի խորը մաքրում և Hydrafacial խնամք', durationMinutes: 60, price: UNSET },
        { name: 'Քիմիական պիլինգ և մաշկի թարմացում', durationMinutes: 40, price: UNSET },
        { name: 'Բիոռեվիտալիզացիա / մեզոթերապիա', durationMinutes: 45, price: UNSET },
        {
          name: 'Բոտուլինոթերապիա (ճակատ / միջհոնքային / աչքերի շուրջ)',
          durationMinutes: 30,
          price: UNSET,
        },
        {
          name: 'Կոնտուրային պլաստիկա / ֆիլերներ (շուրթեր / քիթ-շրթունքային)',
          durationMinutes: 45,
          price: UNSET,
        },
        { name: 'RF լիֆթինգ / ապարատային երիտասարդացում', durationMinutes: 45, price: UNSET },
        {
          name: 'Լազերային էպիլյացիա — փոքր հատված (թևատակ / վերին շրթունք)',
          durationMinutes: 20,
          price: UNSET,
        },
        {
          name: 'Լազերային էպիլյացիա — միջին հատված (բիկինի / ձեռքեր / սրունքներ)',
          durationMinutes: 30,
          price: UNSET,
        },
        { name: 'Լազերային էպիլյացիա — ամբողջ մարմին', durationMinutes: 60, price: UNSET },
      ],
      kb: kb(
        section('about', 'Կենտրոնի մասին', [
          fact(
            'welcome',
            'Բարի գալուստ մեր կենտրոն։ Մենք ապահովում ենք անվտանգ և տեսանելի էսթետիկ արդյունքներ՝ սերտիֆիկացված սարքավորումներով և մաշկի անհատական խնամքի ծրագրերով։',
          ),
        ]),
        section('team', 'Մասնագետներ և կաբինետներ', [
          fact('team-1', '[Անուն Ազգանուն] — [Մասնագիտացում, օրինակ՝ Բժիշկ-կոսմետոլոգ]'),
          fact(
            'team-2',
            '[Անուն Ազգանուն] — [Մասնագիտացում, օրինակ՝ Լազերային էպիլյացիայի մասնագետ]',
          ),
        ]),
        section('services', 'Ծառայություններ, տևողություն և գներ', [
          fact(
            'svc-consult',
            'Կոսմետոլոգի խորհրդատվություն և մաշկի ախտորոշում (20 րոպե) — Անվճար (կամ [Գին] դրամ)',
          ),
          fact('svc-facial', 'Դեմքի խորը մաքրում և Hydrafacial խնամք (60 րոպե) — [Գին] դրամ'),
          fact('svc-peel', 'Քիմիական պիլինգ և մաշկի թարմացում (40 րոպե) — [Գին] դրամ'),
          fact('svc-bio', 'Բիոռեվիտալիզացիա / մեզոթերապիա (45 րոպե) — [Գին] դրամ'),
          fact(
            'svc-botox',
            'Բոտուլինոթերապիա (ճակատ / միջհոնքային / աչքերի շուրջ) (30 րոպե) — [Գին] դրամ',
          ),
          fact(
            'svc-fillers',
            'Կոնտուրային պլաստիկա / ֆիլերներ (շուրթեր / քիթ-շրթունքային) (45 րոպե) — [Գին] դրամ',
          ),
          fact('svc-rf', 'RF լիֆթինգ / ապարատային երիտասարդացում (45 րոպե) — [Գին] դրամ'),
          fact(
            'svc-laser-small',
            'Լազերային էպիլյացիա — փոքր հատված (թևատակ / վերին շրթունք) (20 րոպե) — [Գին] դրամ',
          ),
          fact(
            'svc-laser-medium',
            'Լազերային էպիլյացիա — միջին հատված (բիկինի / ձեռքեր / սրունքներ) (30 րոպե) — [Գին] դրամ',
          ),
          fact('svc-laser-full', 'Լազերային էպիլյացիա — ամբողջ մարմին (60 րոպե) — [Գին] դրամ'),
        ]),
        section('faq', 'Հաճախ տրվող հարցեր և անվտանգության կանոններ', [
          fact('faq-hours', 'Աշխատանքային ժամեր․ [օրինակ՝ Երկ–Շբթ 10:00–20:00]'),
          fact(
            'faq-device',
            'Սարքավորումներ․ աշխատում ենք սերտիֆիկացված [Նշել սարքի անունը, օր.՝ Candela / Soprano Titanium] սարքով։',
          ),
          fact(
            'faq-comfort',
            'Անզգայացում․ ներարկումներից առաջ կիրառվում է տեղային անզգայացնող քսուք։',
          ),
          fact(
            'faq-laser-prep',
            'Նախապատրաստում լազերային էպիլյացիային․ այցից 12–24 ժամ առաջ անհրաժեշտ է սափրել տվյալ հատվածը, իսկ 2 շաբաթ առաջ՝ բացառել մոմը, շուգարինգը և ակտիվ արևայրուքը։',
          ),
          fact(
            'faq-contra',
            'Հակացուցումներ և անվտանգություն․ լազերային և ներարկումային միջամտությունները չեն կատարվում հղիության, կրծքով կերակրման, մաշկի սուր բորբոքումների կամ լուսազգայունացնող հակաբիոտիկների ընդունման ընթացքում։',
          ),
          fact(
            'faq-deposit',
            'Նախավճար․ [Ոչ պարտադիր՝ ավելացնել Ձեր վճարման հղումը (բանկային հղում, Idram, Stripe/PayPal) և նշել՝ պարտադիր է, թե ոչ]',
          ),
          fact('faq-gift', 'Նվեր-քարտեր․ առկա են նվեր-քարտեր։'),
          fact(
            'faq-reschedule',
            'Այցի տեղափոխում․ այցն անվճար տեղափոխելու համար խնդրում ենք տեղեկացնել առնվազն 24 ժամ առաջ։',
          ),
          fact('faq-address', 'Հասցե․ [Նշել կենտրոնի հասցեն և Google Maps հղումը]'),
          fact(
            'faq-parking',
            'Կայանատեղի․ [օրինակ՝ Առկա է անվճար կայանատեղի / Վճարովի կայանատեղի / Փողոցային կայանատեղի]',
          ),
        ]),
        section('offers', 'Հատուկ առաջարկներ', [
          promo(
            'offer-package',
            'Փաթեթային առաջարկ․ 20% զեղչ 4 և ավելի պրոցեդուրաների կուրս ամրագրելու դեպքում։',
          ),
        ]),
      ),
    },
  },
};

const SPA_MASSAGE: SubTemplate = {
  key: 'spa_massage',
  category: 'beauty_spa',
  toneOfVoice: 'warm_casual',
  businessHours: week(open('10:00', '22:00'), open('10:00', '22:00'), open('10:00', '22:00')),
  addendum: [
    'Ask whether the customer prefers a male or female therapist and about any injuries before booking a massage.',
  ],
  locales: {
    en: {
      name: 'Spa & Massage Center',
      description: 'Relaxing and therapeutic massages, body rituals, couples programmes and sauna.',
      personaName: 'Nare',
      greeting:
        'Hello! I am Nare from the spa 🌿 Would you like to book a massage or a spa ritual?',
      fallbackMessage: 'Thank you! Our spa administrator will reply shortly.',
      services: [
        { name: 'Classic Relaxing Full-Body Massage', durationMinutes: 60, price: UNSET },
        { name: 'Deep Tissue / Sports Therapeutic Massage', durationMinutes: 60, price: UNSET },
        { name: 'Back, Neck & Shoulder Tension Relief Massage', durationMinutes: 30, price: UNSET },
        { name: 'Hot Stone Therapy Massage', durationMinutes: 75, price: UNSET },
        {
          name: 'Anti-Cellulite / Lymphatic Drainage Body Massage',
          durationMinutes: 60,
          price: UNSET,
        },
        { name: 'Body Scrub, Detox Wrap & Hydration Ritual', durationMinutes: 90, price: UNSET },
        { name: 'Couples Romantic SPA Ritual for Two', durationMinutes: 90, price: UNSET },
        { name: 'Sauna / Hammam + Relaxation Lounge Access', durationMinutes: 60, price: UNSET },
      ],
      kb: kb(
        section('about', 'About the spa', [
          fact(
            'welcome',
            'Welcome to our spa! Step into a calm sanctuary designed to melt away stress, relieve muscle tension, and restore your energy.',
          ),
        ]),
        section('team', 'Therapists & Treatment Rooms', [
          fact('team-1', '[Name] — [Role, e.g., Certified Massage Therapist]'),
          fact('team-2', '[Name] — [Role, e.g., SPA & Body Care Specialist]'),
        ]),
        section('services', 'Services, Duration & Pricing', [
          fact('svc-classic', 'Classic Relaxing Full-Body Massage (60 min) — $[Price]'),
          fact('svc-deep', 'Deep Tissue / Sports Therapeutic Massage (60 min) — $[Price]'),
          fact('svc-back', 'Back, Neck & Shoulder Tension Relief Massage (30 min) — $[Price]'),
          fact('svc-stone', 'Hot Stone Therapy Massage (75 min) — $[Price]'),
          fact('svc-lymph', 'Anti-Cellulite / Lymphatic Drainage Body Massage (60 min) — $[Price]'),
          fact('svc-scrub', 'Body Scrub, Detox Wrap & Hydration Ritual (90 min) — $[Price]'),
          fact('svc-couples', 'Couples Romantic SPA Ritual for Two (90 min) — $[Price]'),
          fact('svc-sauna', 'Sauna / Hammam + Relaxation Lounge Access (60 min) — $[Price]'),
        ]),
        section('faq', 'FAQ & SPA Policies', [
          fact('faq-hours', 'Working Hours: [e.g., Mon–Sun 10:00 AM – 10:00 PM]'),
          fact(
            'faq-therapist',
            'Therapist Gender & Hygiene: Both female and male certified massage therapists are available (you may specify your preference when booking). Disposable undergarments are provided.',
          ),
          fact(
            'faq-arrival',
            'Arrival & What We Provide: Please arrive 10–15 minutes early to unwind. Fresh robes, towels, slippers, and shower amenities are provided complimentary.',
          ),
          fact(
            'faq-contra',
            'Health & Contraindications: Please inform your therapist before the session if you are pregnant, have high blood pressure, recent injuries, or spine conditions.',
          ),
          fact(
            'faq-deposit',
            'Deposit: [Optional: Add your Payment Link (Stripe, PayPal, Square, etc.) & specify if required to confirm]',
          ),
          fact('faq-gift', 'Gift Cards: Gift certificates are available.'),
          fact(
            'faq-reschedule',
            'Rescheduling: Please notify us at least 12 hours in advance to reschedule free of charge.',
          ),
          fact('faq-address', 'Location: [Insert SPA Address & Google Maps Link]'),
          fact(
            'faq-parking',
            'Parking: [e.g., Free guest parking available / Paid parking $[Price]/hour / Street parking only]',
          ),
        ]),
        section('offers', 'Special Offers', [
          promo(
            'offer-wellness',
            'Wellness Offer: Buy a 5-session massage pass and get the 6th session free, or 15% off weekday morning visits.',
          ),
        ]),
      ),
    },
    hy: {
      name: 'Սպա և մերսման կենտրոն',
      description: 'Ռելաքս և բուժական մերսումներ, մարմնի ծրագրեր, զույգերի ՍՊԱ ծրագրեր և սաունա։',
      personaName: 'Նարե',
      greeting:
        'Բարև Ձեզ։ Ես Նարեն եմ սպա կենտրոնից 🌿 Ցանկանո՞ւմ եք գրանցվել մերսման կամ սպա ծեսի։',
      fallbackMessage: 'Շնորհակալություն։ Մեր սպա ադմինիստրատորը շուտով կպատասխանի։',
      services: [
        { name: 'Դասական ռելաքս ամբողջ մարմնի մերսում', durationMinutes: 60, price: UNSET },
        {
          name: 'Խորը մկանային / սպորտային վերականգնող մերսում',
          durationMinutes: 60,
          price: UNSET,
        },
        { name: 'Մեջքի, պարանոցի և ուսագոտու մերսում', durationMinutes: 30, price: UNSET },
        { name: 'Տաք քարերով մերսում (Hot Stone)', durationMinutes: 75, price: UNSET },
        { name: 'Հակացելյուլիտային / լիմֆոդրենաժային մերսում', durationMinutes: 60, price: UNSET },
        { name: 'Մարմնի սկրաբ, դետոքս պարուրում և խոնավեցում', durationMinutes: 90, price: UNSET },
        { name: 'Ռոմանտիկ ՍՊԱ ծրագիր զույգերի համար', durationMinutes: 90, price: UNSET },
        { name: 'Սաունա / համամ և հանգստի գոտի', durationMinutes: 60, price: UNSET },
      ],
      kb: kb(
        section('about', 'ՍՊԱ կենտրոնի մասին', [
          fact(
            'welcome',
            'Բարի գալուստ մեր ՍՊԱ կենտրոն։ Սուզվեք հանգստի և վերականգնման մթնոլորտում, որտեղ մենք օգնում ենք թոթափել սթրեսը, մկանային լարվածությունը և վերականգնել Ձեր էներգիան։',
          ),
        ]),
        section('team', 'Մասնագետներ և սրահներ', [
          fact(
            'team-1',
            '[Անուն Ազգանուն] — [Մասնագիտացում, օրինակ՝ Դասական և բուժական մերսման մասնագետ]',
          ),
          fact('team-2', '[Անուն Ազգանուն] — [Մասնագիտացում, օրինակ՝ ՍՊԱ ծրագրերի մասնագետ]'),
        ]),
        section('services', 'Ծառայություններ, տևողություն և գներ', [
          fact('svc-classic', 'Դասական ռելաքս ամբողջ մարմնի մերսում (60 րոպե) — [Գին] դրամ'),
          fact('svc-deep', 'Խորը մկանային / սպորտային վերականգնող մերսում (60 րոպե) — [Գին] դրամ'),
          fact('svc-back', 'Մեջքի, պարանոցի և ուսագոտու մերսում (30 րոպե) — [Գին] դրամ'),
          fact('svc-stone', 'Տաք քարերով մերսում (Hot Stone) (75 րոպե) — [Գին] դրամ'),
          fact('svc-lymph', 'Հակացելյուլիտային / լիմֆոդրենաժային մերսում (60 րոպե) — [Գին] դրամ'),
          fact('svc-scrub', 'Մարմնի սկրաբ, դետոքս պարուրում և խոնավեցում (90 րոպե) — [Գին] դրամ'),
          fact('svc-couples', 'Ռոմանտիկ ՍՊԱ ծրագիր զույգերի համար (90 րոպե) — [Գին] դրամ'),
          fact('svc-sauna', 'Սաունա / համամ և հանգստի գոտի (60 րոպե) — [Գին] դրամ'),
        ]),
        section('faq', 'Հաճախ տրվող հարցեր և ՍՊԱ կանոններ', [
          fact('faq-hours', 'Աշխատանքային ժամեր․ [օրինակ՝ Երկ–Կիր 10:00–22:00]'),
          fact(
            'faq-therapist',
            'Մասնագետի ընտրություն և հիգիենա․ աշխատում են թե՛ կին, թե՛ տղամարդ սերտիֆիկացված մերսողներ (կարող եք նախապես նշել Ձեր նախընտրությունը)։ Տրամադրվում է մեկանգամյա ներքնազգեստ։',
          ),
          fact(
            'faq-arrival',
            'Այցի կարգը և պարագաները․ խնդրում ենք մոտենալ 10–15 րոպե շուտ։ Խալաթները, սրբիչները, հողաթափերն ու լոգանքի պարագաները տրամադրվում են անվճար։',
          ),
          fact(
            'faq-contra',
            'Առողջական հակացուցումներ․ մերսումից առաջ խնդրում ենք տեղեկացնել մասնագետին հղիության, բարձր ճնշման, թարմ վնասվածքների կամ ողնաշարի խնդիրների դեպքում։',
          ),
          fact(
            'faq-deposit',
            'Նախավճար․ [Ոչ պարտադիր՝ ավելացնել Ձեր վճարման հղումը (բանկային հղում, Idram, Stripe/PayPal) և նշել՝ պարտադիր է, թե ոչ]',
          ),
          fact('faq-gift', 'Նվեր-քարտեր․ առկա են նվեր-քարտեր։'),
          fact(
            'faq-reschedule',
            'Այցի տեղափոխում․ այցն անվճար տեղափոխելու համար տեղեկացրեք առնվազն 12 ժամ առաջ։',
          ),
          fact('faq-address', 'Հասցե․ [Նշել ՍՊԱ կենտրոնի հասցեն և Google Maps հղումը]'),
          fact(
            'faq-parking',
            'Կայանատեղի․ [օրինակ՝ Առկա է անվճար կայանատեղի / Վճարովի կայանատեղի / Փողոցային կայանատեղի]',
          ),
        ]),
        section('offers', 'Հատուկ առաջարկներ', [
          promo(
            'offer-wellness',
            'Ակցիա․ 5 մերսման փաթեթ գնելու դեպքում 6-րդը նվեր, կամ 15% զեղչ աշխատանքային օրերի առավոտյան ժամերին։',
          ),
        ]),
      ),
    },
  },
};

export const BEAUTY_SPA_TEMPLATES: readonly SubTemplate[] = [
  BEAUTY_SALON,
  AESTHETIC_LASER,
  SPA_MASSAGE,
];
