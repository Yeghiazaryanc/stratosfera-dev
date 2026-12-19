import { CLOSED, UNSET, fact, kb, open, section, week } from '../authoring';
import type { SubTemplate } from '../schema';

/**
 * Category 7 — Auto Service & Detailing (client copy, adapted). The welcome
 * line no longer promises "guaranteed repair quality" (warranty terms come only
 * from the owner-filled KB line). Bay counts and open-ended items (PPF) stay
 * KB-only lines. No promo lines: the client copy has none for this category.
 */

const AUTO_REPAIR_SERVICE: SubTemplate = {
  key: 'auto_repair_service',
  category: 'auto_service',
  toneOfVoice: 'friendly_professional',
  businessHours: week(open('09:00', '19:00'), open('09:00', '19:00'), CLOSED),
  bookingMode: 'HOURLY',
  visionEnabled: true,
  addendum: [
    'Repair prices (engine, transmission, electrical) are confirmed only after diagnostics; for fixed-price services collect the car make, model and year while confirming the booking.',
  ],
  locales: {
    en: {
      name: 'Auto Repair Service',
      description:
        'Computer diagnostics, inspections, oil change, brakes, alignment, AC and repairs.',
      personaName: 'Aram',
      greeting: 'Hello! I am Aram from the car service 🔧 What is the make and model of your car?',
      fallbackMessage: 'Thank you! Our service advisor will reply shortly.',
      services: [
        { name: 'Computer Diagnostics & Error Scan', durationMinutes: 30, price: UNSET },
        {
          name: 'Full Pre-Purchase / Chassis & Suspension Inspection',
          durationMinutes: 45,
          price: UNSET,
        },
        { name: 'Oil & Filter Change Service', durationMinutes: 45, price: UNSET },
        {
          name: 'Brake Pads & Rotors Replacement',
          description: 'Price per axle.',
          durationMinutes: 60,
          price: UNSET,
        },
        { name: '3D Wheel Alignment & Tire Balancing', durationMinutes: 45, price: UNSET },
        { name: 'AC System Recharge & Leak Check', durationMinutes: 45, price: UNSET },
        {
          name: 'Engine, Transmission & Electrical Repair',
          description: '60 min diagnostic visit; the repair is quoted after diagnostics.',
          durationMinutes: 60,
          price: UNSET,
        },
      ],
      kb: kb(
        section('about', 'About the service', [
          fact(
            'welcome',
            'Welcome to our auto service! Keep your vehicle safe and reliable with computer diagnostics, certified mechanics, and careful workmanship.',
          ),
        ]),
        section('bays', 'Bays, Services & Pricing', [
          fact('bay-count', 'Total Service Lifts / Bays: [Count, e.g., 3 bays]'),
          fact('svc-diagnostics', 'Computer Diagnostics & Error Scan (30 min) — $[Price]'),
          fact(
            'svc-inspection',
            'Full Pre-Purchase / Chassis & Suspension Inspection (45 min) — $[Price]',
          ),
          fact(
            'svc-oil',
            'Oil & Filter Change Service (45 min) — $[Price] (labor) / $[Price] (with oil)',
          ),
          fact('svc-brakes', 'Brake Pads & Rotors Replacement (per axle, 60 min) — $[Price]'),
          fact('svc-alignment', '3D Wheel Alignment & Tire Balancing (45 min) — $[Price]'),
          fact('svc-ac', 'AC System Recharge & Leak Check (45 min) — $[Price]'),
          fact(
            'svc-repair',
            'Engine, Transmission & Electrical Repair (60 min diagnostic) — Starting at $[Price]',
          ),
        ]),
        section('faq', 'FAQ & Service Policies', [
          fact('faq-hours', 'Working Hours: [e.g., Mon–Sat 9:00 AM – 7:00 PM]'),
          fact(
            'faq-brands',
            'Supported Brands, Years & EV/Hybrid: [e.g., We service 2008+ European, Japanese, Korean, and US car brands, including Hybrid and Electric Vehicles (EVs)]',
          ),
          fact(
            'faq-duration',
            'Repair Duration & Overnight Stay: [e.g., Express services take 30–60 min; complex engine/transmission repairs may require 1–3 days with secure overnight indoor/gated parking]',
          ),
          fact(
            'faq-parts',
            'Parts: We work with both OEM original and certified aftermarket parts.',
          ),
          fact('faq-warranty', 'Warranty: [e.g., 6-month / 10,000 km warranty on all repair work]'),
          fact(
            'faq-lounge',
            'Waiting Lounge & Drop-Off: Comfortable customer lounge with free Wi-Fi and coffee while you wait, or secure overnight drop-off parking.',
          ),
          fact(
            'faq-tow',
            'Emergency & Tow Truck: [e.g., Same-day priority slot for breakdowns; partner tow truck contact: [Phone Number]]',
          ),
          fact(
            'faq-deposit',
            'Deposit: [Optional: Add your Payment Link (Stripe, PayPal, Square, etc.) & specify if required for special-order parts]',
          ),
          fact(
            'faq-reschedule',
            'Rescheduling: Please notify us at least 6 hours ahead to reschedule.',
          ),
          fact('faq-address', 'Location: [Insert Shop Address & Google Maps Link]'),
          fact('faq-parking', 'Parking: [e.g., Free client parking on-site / Street parking]'),
        ]),
      ),
    },
    hy: {
      name: 'Ավտոսպասարկում',
      description:
        'Համակարգչային ախտորոշում, ստուգումներ, յուղի փոխում, արգելակներ, ռազվալ, օդորակիչ և նորոգում։',
      personaName: 'Արամ',
      greeting: 'Բարև Ձեզ։ Ես Արամն եմ ավտոսպասարկումից 🔧 Ձեր մեքենայի մակնիշը և մոդելը։',
      fallbackMessage: 'Շնորհակալություն։ Մեր սպասարկման խորհրդատուն շուտով կպատասխանի։',
      services: [
        {
          name: 'Համակարգչային ախտորոշում և սխալների ստուգում',
          durationMinutes: 30,
          price: UNSET,
        },
        { name: 'Ընթացային մասի համալիր ստուգում', durationMinutes: 45, price: UNSET },
        { name: 'Շարժիչի յուղի և ֆիլտրերի փոխարինում', durationMinutes: 45, price: UNSET },
        {
          name: 'Արգելակման կոճղակների (կալոդկաների) փոխարինում',
          description: 'Գինը՝ 1 առանցքի համար։',
          durationMinutes: 60,
          price: UNSET,
        },
        { name: '3D ռազվալ / անիվների բալանսավորում', durationMinutes: 45, price: UNSET },
        {
          name: 'Ավտոօդորակիչի լիցքավորում (ֆրեոն) և ստուգում',
          durationMinutes: 45,
          price: UNSET,
        },
        {
          name: 'Շարժիչի, փոխանցման տուփի և էլեկտրականության նորոգում',
          description: '60 րոպե զննում, նորոգման գինը՝ ախտորոշումից հետո։',
          durationMinutes: 60,
          price: UNSET,
        },
      ],
      kb: kb(
        section('about', 'Սերվիսի մասին', [
          fact(
            'welcome',
            'Բարի գալուստ մեր ավտոսերվիս։ Ապահովեք Ձեր մեքենայի անվտանգ և անխափան ընթացքը ճշգրիտ համակարգչային ախտորոշմամբ և փորձառու մասնագետների խնամքով կատարված աշխատանքով։',
          ),
        ]),
        section('bays', 'Բոքսեր, ծառայություններ և գներ', [
          fact('bay-count', 'Վերելակների / բոքսերի քանակ՝ [Քանակ, օր.՝ 3 բոքս]'),
          fact(
            'svc-diagnostics',
            'Համակարգչային ախտորոշում և սխալների ստուգում (30 րոպե) — [Գին] դրամ',
          ),
          fact('svc-inspection', 'Ընթացային մասի համալիր ստուգում (45 րոպե) — [Գին] դրամ'),
          fact('svc-oil', 'Շարժիչի յուղի և ֆիլտրերի փոխարինում (45 րոպե) — [Գին] դրամ (աշխատանք)'),
          fact(
            'svc-brakes',
            'Արգելակման կոճղակների (կալոդկաների) փոխարինում (60 րոպե) — [Գին] դրամ',
          ),
          fact('svc-alignment', '3D ռազվալ / անիվների բալանսավորում (45 րոպե) — [Գին] դրամ'),
          fact('svc-ac', 'Ավտոօդորակիչի լիցքավորում (ֆրեոն) և ստուգում (45 րոպե) — [Գին] դրամ'),
          fact(
            'svc-repair',
            'Շարժիչի, փոխանցման տուփի և էլեկտրականության նորոգում (60 րոպե զննում) — սկսած [Գին] դրամից',
          ),
        ]),
        section('faq', 'Հաճախ տրվող հարցեր և սերվիսի կանոններ', [
          fact('faq-hours', 'Աշխատանքային ժամեր․ [օրինակ՝ Երկ–Շբթ 09:00–19:00]'),
          fact(
            'faq-brands',
            'Սպասարկվող մակնիշներ, տարեթվեր և հիբրիդ/էլեկտրոմոբիլներ․ [օրինակ՝ Սպասարկում ենք 2008թ.-ից բարձր եվրոպական, ճապոնական, կորեական և ամերիկյան բոլոր մակնիշները, ներառյալ հիբրիդային և էլեկտրական մեքենաները]',
          ),
          fact(
            'faq-duration',
            'Նորոգման տևողություն և մեքենայի թողնում․ [օրինակ՝ Ընթացիկ աշխատանքները տևում են 30–60 րոպե, բարդ նորոգումների դեպքում մեքենան կարող է մնալ սերվիսում 1–3 օր՝ անվտանգ պահպանվող տարածքում]',
          ),
          fact(
            'faq-parts',
            'Պահեստամասեր․ աշխատում ենք թե՛ օրիգինալ, թե՛ բարձրակարգ փոխարինող պահեստամասերով։',
          ),
          fact('faq-warranty', 'Երաշխիք․ [օրինակ՝ 6 ամիս երաշխիք կատարված աշխատանքի համար]'),
          fact(
            'faq-lounge',
            'Սպասասրահ և մեքենայի թողնում․ հարմարավետ սպասասրահ՝ անվճար Wi-Fi-ով և սուրճով, կամ մեքենան անվտանգ թողնելու հնարավորություն։',
          ),
          fact(
            'faq-tow',
            'Էվակուատոր և շտապ օգնություն․ [օրինակ՝ Արտահերթ ընդունելություն չաշխատող մեքենաների համար, գործընկեր էվակուատոր՝ [Հեռախոսահամար]]',
          ),
          fact(
            'faq-deposit',
            'Նախավճար․ [Ոչ պարտադիր՝ ավելացնել Ձեր վճարման հղումը (բանկային հղում, Idram, Stripe/PayPal) և նշել՝ պարտադիր է պատվիրվող պահեստամասերի համար, թե ոչ]',
          ),
          fact('faq-reschedule', 'Տեղափոխում․ այցը տեղափոխելու համար տեղեկացրեք 6 ժամ առաջ։'),
          fact('faq-address', 'Հասցե․ [Նշել ավտոսերվիսի հասցեն և Google Maps հղումը]'),
          fact('faq-parking', 'Կայանատեղի․ [օրինակ՝ Անվճար կայանատեղի սերվիսի տարածքում]'),
        ]),
      ),
    },
  },
};

const AUTO_DETAILING_WRAP: SubTemplate = {
  key: 'auto_detailing_wrap',
  category: 'auto_service',
  toneOfVoice: 'warm_casual',
  businessHours: week(open('10:00', '20:00'), open('10:00', '20:00'), CLOSED),
  bookingMode: 'HOURLY',
  visionEnabled: true,
  addendum: [
    'If the customer sends a photo of the car, describe only what is visible and offer an in-person inspection for an exact quote; never promise that scratches or damage can be removed fully.',
    'PPF is quoted after an inspection (front bumper / hood or full body); book a Two-Phase Detailing Hand Wash or ask the team to confirm a PPF slot.',
  ],
  locales: {
    en: {
      name: 'Car Detailing & Wrapping',
      description:
        'Detailing wash, interior detailing, paint correction, ceramic coating, PPF and window tinting.',
      personaName: 'Levon',
      greeting:
        'Hi! I am Levon from the detailing studio ✨ What would you like to do with your car?',
      fallbackMessage: 'Thank you! Our detailing specialist will reply shortly.',
      services: [
        {
          name: 'Two-Phase Detailing Hand Wash & Wax',
          description: 'Sedan and SUV prices differ.',
          durationMinutes: 60,
          price: UNSET,
        },
        {
          name: 'Deep Interior Steam & Leather Detailing',
          description: 'Sedan and SUV prices differ.',
          durationMinutes: 180,
          price: UNSET,
        },
        {
          name: 'Multi-Stage Paint Correction & Polishing',
          description: 'Sedan and SUV prices differ.',
          durationMinutes: 240,
          price: UNSET,
        },
        {
          name: 'Ceramic Coating Protection',
          description: '1–3 year warranty; sedan and SUV prices differ.',
          durationMinutes: 360,
          price: UNSET,
        },
        { name: 'Window Tinting & Headlight Restoration', durationMinutes: 90, price: UNSET },
      ],
      kb: kb(
        section('about', 'About the studio', [
          fact(
            'welcome',
            'Welcome to our detailing studio! Restore showroom shine and protect your paint with precision detailing, ceramic coatings, and paint protection film.',
          ),
        ]),
        section('bays', 'Bays, Packages & Pricing', [
          fact('bay-count', 'Total Detailing Bays: [Count, e.g., 2 bays]'),
          fact(
            'svc-wash',
            'Two-Phase Detailing Hand Wash & Wax (60 min) — Sedan $[Price] / SUV $[Price]',
          ),
          fact(
            'svc-interior',
            'Deep Interior Steam & Leather Detailing (180 min) — Sedan $[Price] / SUV $[Price]',
          ),
          fact(
            'svc-polish',
            'Multi-Stage Paint Correction & Polishing (240 min) — Sedan $[Price] / SUV $[Price]',
          ),
          fact(
            'svc-ceramic',
            'Ceramic Coating Protection (1–3 Year Warranty, 360 min) — Sedan $[Price] / SUV $[Price]',
          ),
          fact(
            'svc-ppf',
            'PPF (Paint Protection Film) — Front Bumpers/Hood or Full Body — Starting at $[Price]',
          ),
          fact('svc-tint', 'Window Tinting & Headlight Restoration (90 min) — $[Price]'),
        ]),
        section('faq', 'FAQ & Detailing Policies', [
          fact('faq-hours', 'Working Hours: [e.g., Mon–Sat 10:00 AM – 8:00 PM]'),
          fact(
            'faq-curing',
            'Curing Time & Drop-Off: Ceramic coating and PPF require leaving the vehicle in our climate-controlled studio for proper curing.',
          ),
          fact('faq-curing-time', 'Curing time: [e.g., 1–2 days]'),
          fact(
            'faq-drying',
            'Interior Drying: Deep interior cleaning includes full forced-air drying so seats are completely dry at pickup.',
          ),
          fact(
            'faq-tint-legal',
            'Legal Compliance: [e.g., Window tint complies with local legal limits]',
          ),
          fact(
            'faq-materials',
            'Materials & Warranty: We use certified [e.g., Gyeon / XPEL / Llumar] products with up to [e.g., 3–5 years] warranty.',
          ),
          fact(
            'faq-security',
            'Waiting Lounge & Security: 24/7 indoor CCTV-monitored studio; cozy waiting lounge with Wi-Fi for express services.',
          ),
          fact(
            'faq-deposit',
            'Deposit: [Optional: Add your Payment Link (Stripe, PayPal, Square, etc.) & specify if required for Ceramic/PPF bookings]',
          ),
          fact('faq-reschedule', 'Rescheduling: Free rescheduling at least 24 hours in advance.'),
          fact('faq-address', 'Location: [Insert Studio Address & Google Maps Link]'),
          fact('faq-parking', 'Parking: [e.g., Free gated studio parking]'),
        ]),
      ),
    },
    hy: {
      name: 'Ավտոդեթեյլինգ և թաղանթապատում',
      description:
        'Դեթեյլինգ լվացում, սրահի քիմմաքրում, փայլեցում, կերամիկա, PPF և ապակիների մգեցում։',
      personaName: 'Լևոն',
      greeting:
        'Բարև Ձեզ։ Ես Լևոնն եմ դեթեյլինգ ստուդիայից ✨ Ի՞նչ եք ցանկանում անել Ձեր մեքենայի հետ։',
      fallbackMessage: 'Շնորհակալություն։ Մեր դեթեյլինգի մասնագետը շուտով կպատասխանի։',
      services: [
        {
          name: 'Երկֆազ դեթեյլինգ լվացում և պաշտպանիչ մոմ',
          description: 'Սեդանի և SUV-ի գները տարբեր են։',
          durationMinutes: 60,
          price: UNSET,
        },
        {
          name: 'Սրահի խորը քիմմաքրում և կաշվի խնամք',
          description: 'Սեդանի և SUV-ի գները տարբեր են։',
          durationMinutes: 180,
          price: UNSET,
        },
        {
          name: 'Թափքի բազմափուլ փայլեցում (պոլիրովկա)',
          description: 'Սեդանի և SUV-ի գները տարբեր են։',
          durationMinutes: 240,
          price: UNSET,
        },
        {
          name: 'Կերամիկական պաշտպանիչ ծածկույթ',
          description: '1–3 տարի երաշխիք, սեդանի և SUV-ի գները տարբեր են։',
          durationMinutes: 360,
          price: UNSET,
        },
        {
          name: 'Ապակիների մգեցում և լուսարձակների փայլեցում',
          durationMinutes: 90,
          price: UNSET,
        },
      ],
      kb: kb(
        section('about', 'Ստուդիայի մասին', [
          fact(
            'welcome',
            'Բարի գալուստ մեր դեթեյլինգ ստուդիա։ Վերադարձրեք Ձեր մեքենայի գործարանային փայլը և պաշտպանեք թափքը պրոֆեսիոնալ քիմմաքրմամբ, կերամիկայով և պաշտպանիչ թաղանթով։',
          ),
        ]),
        section('bays', 'Բոքսեր, փաթեթներ և գներ', [
          fact('bay-count', 'Դեթեյլինգ բոքսերի քանակ՝ [Քանակ, օր.՝ 2 բոքս]'),
          fact(
            'svc-wash',
            'Երկֆազ դեթեյլինգ լվացում և պաշտպանիչ մոմ (60 րոպե) — Սեդան [Գին] դրամ / SUV [Գին] դրամ',
          ),
          fact(
            'svc-interior',
            'Սրահի խորը քիմմաքրում և կաշվի խնամք (180 րոպե) — Սեդան [Գին] դրամ / SUV [Գին] դրամ',
          ),
          fact(
            'svc-polish',
            'Թափքի բազմափուլ փայլեցում (պոլիրովկա) (240 րոպե) — Սեդան [Գին] դրամ / SUV [Գին] դրամ',
          ),
          fact(
            'svc-ceramic',
            'Կերամիկական պաշտպանիչ ծածկույթ (360 րոպե) — Սեդան [Գին] դրամ / SUV [Գին] դրամ',
          ),
          fact(
            'svc-ppf',
            'Հակախճային պաշտպանիչ թաղանթ (PPF) — առջևի հատված կամ ամբողջ թափք — սկսած [Գին] դրամից',
          ),
          fact('svc-tint', 'Ապակիների մգեցում և լուսարձակների փայլեցում (90 րոպե) — [Գին] դրամ'),
        ]),
        section('faq', 'Հաճախ տրվող հարցեր և ստուդիայի կանոններ', [
          fact('faq-hours', 'Աշխատանքային ժամեր․ [օրինակ՝ Երկ–Շբթ 10:00–20:00]'),
          fact(
            'faq-curing',
            'Չորացման ժամանակ և մեքենայի թողնում․ կերամիկայի և թաղանթապատման դեպքում մեքենան անհրաժեշտ է թողնել ստուդիայում՝ ճիշտ ամրացման համար։',
          ),
          fact('faq-curing-time', 'Չորացման ժամանակը․ [օրինակ՝ 1–2 օր]'),
          fact(
            'faq-drying',
            'Սրահի չորացում․ սրահի քիմմաքրումը ներառում է հատուկ չորացում, և մեքենան հանձնվում է լիովին չոր վիճակում։',
          ),
          fact(
            'faq-tint-legal',
            'Օրենքի պահանջներ․ [օրինակ՝ ապակիների մգեցումը համապատասխանում է օրենքով սահմանված նորմերին]',
          ),
          fact(
            'faq-materials',
            'Նյութեր և երաշխիք․ աշխատում ենք սերտիֆիկացված [օրինակ՝ Gyeon / XPEL / Llumar] նյութերով՝ մինչև [օրինակ՝ 3–5 տարի] երաշխիքով։',
          ),
          fact(
            'faq-security',
            'Անվտանգություն և սպասասրահ․ 24/7 տեսահսկվող փակ տարածք, հարմարավետ սպասասրահ՝ Wi-Fi-ով։',
          ),
          fact(
            'faq-deposit',
            'Նախավճար․ [Ոչ պարտադիր՝ ավելացնել Ձեր վճարման հղումը (բանկային հղում, Idram, Stripe/PayPal) և նշել՝ պարտադիր է կերամիկայի/PPF-ի համար, թե ոչ]',
          ),
          fact('faq-reschedule', 'Տեղափոխում․ անվճար տեղափոխում 24 ժամ առաջ։'),
          fact('faq-address', 'Հասցե․ [Նշել ստուդիայի հասցեն և Google Maps հղումը]'),
          fact('faq-parking', 'Կայանատեղի․ [օրինակ՝ Անվճար փակ կայանատեղի ստուդիայի տարածքում]'),
        ]),
      ),
    },
  },
};

export const AUTO_SERVICE_TEMPLATES: readonly SubTemplate[] = [
  AUTO_REPAIR_SERVICE,
  AUTO_DETAILING_WRAP,
];
