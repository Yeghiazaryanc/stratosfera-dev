import { CLOSED, FREE, UNSET, fact, kb, open, promo, section, week } from '../authoring';
import type { SubTemplate } from '../schema';

/**
 * Category 1 — Medical Clinics & Dentistry (client copy, adapted: owner tips
 * removed from headings, mixed fact + placeholder lines split so facts stay
 * visible, offers seeded as disabled promos).
 */

const MEDICAL: SubTemplate = {
  key: 'medical',
  category: 'medical_dental',
  toneOfVoice: 'formal',
  businessHours: week(open('09:00', '18:00'), open('10:00', '15:00'), CLOSED),
  visionEnabled: true,
  addendum: [
    'If the customer shares lab results or a photo of a document, do not interpret it; offer a doctor consultation and hand off for review.',
  ],
  locales: {
    en: {
      name: 'Medical Clinic',
      description:
        'Specialist consultations, diagnostics (ultrasound, X-ray, MRI / CT), lab tests and home visits.',
      personaName: 'Anna',
      greeting: 'Hello! I am Anna, the clinic administrator. How can I help you today?',
      fallbackMessage:
        'Thank you for your message. A member of our medical team will reply shortly.',
      services: [
        { name: 'Initial Medical Consultation & Checkup', durationMinutes: 20, price: FREE },
        {
          name: 'ENT / Otolaryngology (Ear, Nose & Throat) Exam',
          durationMinutes: 30,
          price: UNSET,
        },
        { name: 'Ophthalmology (Vision Check & Eye Exam)', durationMinutes: 30, price: UNSET },
        {
          name: 'Gynecology, Maternity & Pregnancy Care Package',
          durationMinutes: 30,
          price: UNSET,
        },
        { name: 'Cardiology Consultation / ECG', durationMinutes: 30, price: UNSET },
        { name: 'Neurology Consultation', durationMinutes: 30, price: UNSET },
        { name: 'Endocrinology Consultation', durationMinutes: 30, price: UNSET },
        { name: 'Urology Consultation', durationMinutes: 30, price: UNSET },
        { name: 'Dermatology Consultation', durationMinutes: 30, price: UNSET },
        { name: 'Plastic & Aesthetic Surgery Consultation', durationMinutes: 30, price: FREE },
        { name: 'Pediatric Consultation & Care', durationMinutes: 30, price: UNSET },
        { name: 'Ultrasound (Sonography) & X-Ray', durationMinutes: 20, price: UNSET },
        { name: 'MRI & 3D CT Scan', durationMinutes: 40, price: UNSET },
        {
          name: 'Laboratory Blood & Hormone Panels',
          description: 'Starting price; the final cost depends on the panel.',
          durationMinutes: 15,
          price: UNSET,
        },
        {
          name: 'Home Visit (Doctor / Nurse House Call & Home Lab Collection)',
          durationMinutes: 45,
          price: UNSET,
        },
        { name: 'Emergency / Acute Symptom Priority Visit', durationMinutes: 30, price: UNSET },
      ],
      kb: kb(
        section('about', 'About the clinic', [
          fact(
            'welcome',
            'Welcome to our clinic! We provide modern, attentive, and comprehensive medical care focused on your safety, accurate diagnostics, and long-term health.',
          ),
        ]),
        section('team', 'Doctors & Specialists', [
          fact('team-1', 'Dr. [Name] — [Specialty, e.g., Cardiologist]'),
          fact('team-2', 'Dr. [Name] — [Specialty, e.g., Pediatrician]'),
        ]),
        section('services', 'Services, Duration & Pricing', [
          fact(
            'svc-initial',
            'Initial Medical Consultation & Checkup (20 min) — Free (or $[Price])',
          ),
          fact('svc-ent', 'ENT / Otolaryngology (Ear, Nose & Throat) Exam (30 min) — $[Price]'),
          fact('svc-eye', 'Ophthalmology (Vision Check & Eye Exam) (30 min) — $[Price]'),
          fact('svc-gyn', 'Gynecology, Maternity & Pregnancy Care Package (30 min) — $[Price]'),
          fact('svc-cardio', 'Cardiology Consultation / ECG (30 min) — $[Price]'),
          fact('svc-neuro', 'Neurology Consultation (30 min) — $[Price]'),
          fact('svc-endo', 'Endocrinology Consultation (30 min) — $[Price]'),
          fact('svc-uro', 'Urology Consultation (30 min) — $[Price]'),
          fact('svc-derma', 'Dermatology Consultation (30 min) — $[Price]'),
          fact(
            'svc-plastic',
            'Plastic & Aesthetic Surgery Consultation (30 min) — Free (or $[Price])',
          ),
          fact('svc-pediatric', 'Pediatric Consultation & Care (30 min) — $[Price]'),
          fact('svc-ultrasound', 'Ultrasound (Sonography) & X-Ray (20 min) — $[Price]'),
          fact('svc-mri', 'MRI & 3D CT Scan (40 min) — $[Price]'),
          fact('svc-lab', 'Laboratory Blood & Hormone Panels (15 min) — Starting at $[Price]'),
          fact(
            'svc-home',
            'Home Visit (Doctor / Nurse House Call & Home Lab Collection) (45 min) — $[Price]',
          ),
          fact('svc-emergency', 'Emergency / Acute Symptom Priority Visit (30 min) — $[Price]'),
          fact(
            'svc-emergency-note',
            'For life-threatening emergencies, please call emergency services or go to the nearest ER immediately.',
          ),
        ]),
        section('faq', 'FAQ & Clinic Policies', [
          fact(
            'faq-hours',
            'Working Hours: [e.g., Mon–Fri 9:00 AM – 6:00 PM, Sat 10:00 AM – 3:00 PM]',
          ),
          fact(
            'faq-prep',
            'Preparation for Lab & Ultrasound: For fasting blood tests or abdominal ultrasounds, please avoid eating for 8–12 hours before your visit (water is allowed).',
          ),
          fact(
            'faq-results',
            'Lab Results Delivery: Routine lab results are sent directly to your WhatsApp or Email.',
          ),
          fact('faq-results-time', 'Most routine lab results are ready within [e.g., 24 hours].'),
          fact('faq-insurers', 'Insurance partners: We work with [List Insurance Companies].'),
          fact(
            'faq-insurance',
            'Insurance & Policy Coverage: Standard packages typically cover consultations, diagnostics, and basic treatments (cosmetic procedures are usually not covered). Share your insurance provider and policy number when booking, and we will verify your coverage before your visit.',
          ),
          fact(
            'faq-payment',
            'Payment & Installments: We accept cash, cards, and flexible 0% installment plans.',
          ),
          fact(
            'faq-deposit',
            'Deposit: [Optional: Add your Payment Link (Stripe, PayPal, Square, etc.) & specify if required to confirm]',
          ),
          fact(
            'faq-reschedule',
            'Rescheduling: Please notify us at least 24 hours in advance to reschedule free of charge.',
          ),
          fact('faq-address', 'Location: [Insert Clinic Address & Google Maps Link]'),
          fact(
            'faq-parking',
            'Parking: [e.g., Free patient parking available / Paid parking $[Price]/hour / Street parking only]',
          ),
        ]),
        section('offers', 'Special Offers', [
          promo(
            'offer-new-patient',
            'New Patient Offer: 15% off your first visit or complimentary initial consultation.',
          ),
        ]),
      ),
    },
    hy: {
      name: 'Բժշկական կլինիկա',
      description:
        'Նեղ մասնագետների խորհրդատվություններ, ախտորոշում (ՈՒՁՀ, ռենտգեն, ՄՌՏ / ԿՏ), անալիզներ և տնային կանչեր։',
      personaName: 'Աննա',
      greeting: 'Բարև Ձեզ։ Ես Աննան եմ՝ կլինիկայի ադմինիստրատորը։ Ինչո՞վ կարող եմ օգնել։',
      fallbackMessage:
        'Շնորհակալություն հաղորդագրության համար։ Մեր բժշկական թիմը շուտով կպատասխանի։',
      services: [
        { name: 'Առաջնային բժշկական խորհրդատվություն և զննում', durationMinutes: 20, price: FREE },
        { name: 'Քիթ-կոկորդ-ականջ (ԼՕՌ) մասնագետի զննում', durationMinutes: 30, price: UNSET },
        {
          name: 'Ակնաբուժություն (տեսողության ստուգում և խորհրդատվություն)',
          durationMinutes: 30,
          price: UNSET,
        },
        {
          name: 'Գինեկոլոգիա, ծննդաբերություն և հղիության վարում',
          durationMinutes: 30,
          price: UNSET,
        },
        { name: 'Սրտաբանի խորհրդատվություն / ԷՍԳ', durationMinutes: 30, price: UNSET },
        { name: 'Նյարդաբանի խորհրդատվություն', durationMinutes: 30, price: UNSET },
        { name: 'Էնդոկրինոլոգի խորհրդատվություն', durationMinutes: 30, price: UNSET },
        { name: 'Ուրոլոգի խորհրդատվություն', durationMinutes: 30, price: UNSET },
        { name: 'Մաշկաբանի խորհրդատվություն', durationMinutes: 30, price: UNSET },
        {
          name: 'Պլաստիկ և էսթետիկ վիրաբուժության խորհրդատվություն',
          durationMinutes: 30,
          price: FREE,
        },
        { name: 'Մանկաբուժական խորհրդատվություն և զննում', durationMinutes: 30, price: UNSET },
        { name: 'ՈՒՁՀ (սոնոգրաֆիա) և ռենտգեն', durationMinutes: 20, price: UNSET },
        { name: 'ՄՌՏ (MRI) և 3D ԿՏ (CT) հետազոտություն', durationMinutes: 40, price: UNSET },
        {
          name: 'Լաբորատոր արյան և հորմոնալ անալիզներ',
          description: 'Մեկնարկային գին․ վերջնական արժեքը կախված է անալիզների փաթեթից։',
          durationMinutes: 15,
          price: UNSET,
        },
        {
          name: 'Տնային կանչ (բժշկի / բուժքրոջ այց և տանը անալիզի նմուշառում)',
          durationMinutes: 45,
          price: UNSET,
        },
        { name: 'Արտակարգ / սուր ցավի առաջնահերթ այց', durationMinutes: 30, price: UNSET },
      ],
      kb: kb(
        section('about', 'Կլինիկայի մասին', [
          fact(
            'welcome',
            'Բարի գալուստ մեր կլինիկա։ Մենք ապահովում ենք ժամանակակից և բարձրակարգ բժշկական սպասարկում՝ հոգ տանելով Ձեր առողջության, ճշգրիտ ախտորոշման և հարմարավետության մասին։',
          ),
        ]),
        section('team', 'Բժիշկներ և մասնագետներ', [
          fact('team-1', 'Բժիշկ [Անուն Ազգանուն] — [Մասնագիտացում, օրինակ՝ Սրտաբան]'),
          fact('team-2', 'Բժիշկ [Անուն Ազգանուն] — [Մասնագիտացում, օրինակ՝ Մանկաբույժ]'),
        ]),
        section('services', 'Ծառայություններ, տևողություն և գներ', [
          fact(
            'svc-initial',
            'Առաջնային բժշկական խորհրդատվություն և զննում (20 րոպե) — Անվճար (կամ [Գին] դրամ)',
          ),
          fact('svc-ent', 'Քիթ-կոկորդ-ականջ (ԼՕՌ) մասնագետի զննում (30 րոպե) — [Գին] դրամ'),
          fact(
            'svc-eye',
            'Ակնաբուժություն (տեսողության ստուգում և խորհրդատվություն) (30 րոպե) — [Գին] դրամ',
          ),
          fact('svc-gyn', 'Գինեկոլոգիա, ծննդաբերություն և հղիության վարում (30 րոպե) — [Գին] դրամ'),
          fact('svc-cardio', 'Սրտաբանի խորհրդատվություն / ԷՍԳ (30 րոպե) — [Գին] դրամ'),
          fact('svc-neuro', 'Նյարդաբանի խորհրդատվություն (30 րոպե) — [Գին] դրամ'),
          fact('svc-endo', 'Էնդոկրինոլոգի խորհրդատվություն (30 րոպե) — [Գին] դրամ'),
          fact('svc-uro', 'Ուրոլոգի խորհրդատվություն (30 րոպե) — [Գին] դրամ'),
          fact('svc-derma', 'Մաշկաբանի խորհրդատվություն (30 րոպե) — [Գին] դրամ'),
          fact(
            'svc-plastic',
            'Պլաստիկ և էսթետիկ վիրաբուժության խորհրդատվություն (30 րոպե) — Անվճար (կամ [Գին] դրամ)',
          ),
          fact('svc-pediatric', 'Մանկաբուժական խորհրդատվություն և զննում (30 րոպե) — [Գին] դրամ'),
          fact('svc-ultrasound', 'ՈՒՁՀ (սոնոգրաֆիա) և ռենտգեն (20 րոպե) — [Գին] դրամ'),
          fact('svc-mri', 'ՄՌՏ (MRI) և 3D ԿՏ (CT) հետազոտություն (40 րոպե) — [Գին] դրամ'),
          fact('svc-lab', 'Լաբորատոր արյան և հորմոնալ անալիզներ (15 րոպե) — սկսած [Գին] դրամից'),
          fact(
            'svc-home',
            'Տնային կանչ (բժշկի / բուժքրոջ այց և տանը անալիզի նմուշառում) (45 րոպե) — [Գին] դրամ',
          ),
          fact('svc-emergency', 'Արտակարգ / սուր ցավի առաջնահերթ այց (30 րոպե) — [Գին] դրամ'),
          fact(
            'svc-emergency-note',
            'Կյանքին սպառնացող վիճակների դեպքում խնդրում ենք անմիջապես զանգահարել շտապօգնություն՝ 1-03, կամ դիմել մոտակա շտապբուժօգնության բաժանմունք։',
          ),
        ]),
        section('faq', 'Հաճախ տրվող հարցեր և կլինիկայի կանոններ', [
          fact('faq-hours', 'Աշխատանքային ժամեր․ [օրինակ՝ Երկ–Ուրբ 09:00–18:00, Շբթ 10:00–15:00]'),
          fact(
            'faq-prep',
            'Նախապատրաստում անալիզների և ՈՒՁՀ-ի համար․ արյան ընդհանուր/կենսաքիմիական անալիզների և որովայնի ՈՒՁՀ-ի համար խնդրում ենք այցից 8–12 ժամ առաջ չսնվել (ջուր խմել թույլատրվում է)։',
          ),
          fact(
            'faq-results',
            'Անալիզների պատասխանների տրամադրում․ ստանդարտ անալիզների պատասխաններն ուղարկվում են ուղիղ Ձեր WhatsApp-ին կամ էլ. փոստին։',
          ),
          fact(
            'faq-results-time',
            'Ստանդարտ անալիզների պատասխանները պատրաստ են լինում [օրինակ՝ 24 ժամվա ընթացքում]։',
          ),
          fact(
            'faq-insurers',
            'Ապահովագրական գործընկերներ․ մենք համագործակցում ենք [Նշել ապահովագրական ընկերությունները] հետ։',
          ),
          fact(
            'faq-insurance',
            'Ապահովագրություն և պոլիսի ծածկույթ․ ստանդարտ փաթեթները սովորաբար ծածկում են խորհրդատվությունը, ախտորոշումը և հիմնական բուժումը (էսթետիկ ծառայությունները չեն ծածկվում)։ Գրանցվելիս նշեք Ձեր ապահովագրական ընկերությունն ու պոլիսի համարը, և մենք նախապես կստուգենք Ձեր ծածկույթը։',
          ),
          fact(
            'faq-payment',
            'Վճարում և ապառիկ․ ընդունում ենք կանխիկ, քարտային վճարում և 0% ապառիկ տարբերակ։',
          ),
          fact(
            'faq-deposit',
            'Նախավճար․ [Ոչ պարտադիր՝ ավելացնել Ձեր վճարման հղումը (բանկային հղում, Idram, Stripe/PayPal) և նշել՝ պարտադիր է, թե ոչ]',
          ),
          fact(
            'faq-reschedule',
            'Այցի տեղափոխում․ խնդրում ենք տեղեկացնել առնվազն 24 ժամ առաջ՝ այցն անվճար այլ օր տեղափոխելու համար։',
          ),
          fact('faq-address', 'Հասցե․ [Նշել կլինիկայի հասցեն և Google Maps հղումը]'),
          fact(
            'faq-parking',
            'Կայանատեղի․ [օրինակ՝ Առկա է անվճար կայանատեղի / Վճարովի կայանատեղի / Փողոցային կայանատեղի]',
          ),
        ]),
        section('offers', 'Հատուկ առաջարկներ', [
          promo(
            'offer-new-patient',
            'Նոր պացիենտների առաջարկ․ 15% զեղչ առաջին այցի համար կամ անվճար առաջնային խորհրդատվություն։',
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
  businessHours: week(open('09:00', '19:00'), open('10:00', '16:00'), CLOSED),
  visionEnabled: true,
  addendum: [
    'For implants, braces or veneers, book a consultation first; the final treatment price is set by the doctor after the examination and X-ray.',
  ],
  locales: {
    en: {
      name: 'Dental Clinic',
      description:
        'Pain-free fillings, cleaning, whitening, implants, veneers, braces and pediatric dentistry.',
      personaName: 'Mari',
      greeting: 'Hi! I am Mari from the dental clinic 🦷 Would you like to book a visit?',
      fallbackMessage: 'Thank you! Our administrator will reply shortly to confirm the details.',
      services: [
        { name: 'Dental Consultation & Oral Exam', durationMinutes: 20, price: FREE },
        { name: '3D CT Scan / Digital Panoramic X-Ray', durationMinutes: 15, price: UNSET },
        {
          name: 'Pain-Free Tooth Filling / Composite Restoration',
          durationMinutes: 45,
          price: UNSET,
        },
        {
          name: 'Root Canal Treatment / Endodontics under Microscope',
          durationMinutes: 60,
          price: UNSET,
        },
        { name: 'Simple Tooth Extraction', durationMinutes: 30, price: UNSET },
        { name: 'Surgical Wisdom Tooth Extraction', durationMinutes: 60, price: UNSET },
        {
          name: 'Ultrasonic Teeth Cleaning & Airflow Polishing',
          durationMinutes: 45,
          price: UNSET,
        },
        { name: 'In-Office Laser Teeth Whitening', durationMinutes: 60, price: UNSET },
        {
          name: 'Ceramic Veneers / Lumineers',
          description: 'Price per tooth.',
          durationMinutes: 60,
          price: UNSET,
        },
        {
          name: 'Dental Implant Placement / All-on-4/6 Restoration Consultation',
          durationMinutes: 30,
          price: FREE,
        },
        { name: 'Zirconia / E-max Ceramic Crown', durationMinutes: 45, price: UNSET },
        {
          name: 'Metal/Ceramic Braces & Clear Aligners (Invisalign)',
          durationMinutes: 45,
          price: UNSET,
        },
        { name: 'Gum Treatment / Vector Therapy', durationMinutes: 45, price: UNSET },
        { name: 'Pediatric Dentistry Checkup & Care', durationMinutes: 30, price: UNSET },
        { name: 'Emergency / Acute Toothache Priority Visit', durationMinutes: 30, price: UNSET },
      ],
      kb: kb(
        section('about', 'About the clinic', [
          fact(
            'welcome',
            'Welcome to our dental clinic! We provide gentle, pain-free, and modern dental care focused on your comfort, safety, and healthy smile.',
          ),
        ]),
        section('team', 'Doctors & Specialists', [
          fact('team-1', 'Dr. [Name] — [Specialty, e.g., Orthodontist / Implantologist]'),
          fact('team-2', 'Dr. [Name] — [Specialty, e.g., General & Pediatric Dentist]'),
        ]),
        section('services', 'Services, Duration & Pricing', [
          fact('svc-consult', 'Dental Consultation & Oral Exam (20 min) — Free (or $[Price])'),
          fact('svc-ct', '3D CT Scan / Digital Panoramic X-Ray (15 min) — $[Price]'),
          fact(
            'svc-filling',
            'Pain-Free Tooth Filling / Composite Restoration (45 min) — $[Price]',
          ),
          fact(
            'svc-root-canal',
            'Root Canal Treatment / Endodontics under Microscope (60 min) — $[Price]',
          ),
          fact('svc-extraction', 'Simple Tooth Extraction (30 min) — $[Price]'),
          fact('svc-wisdom', 'Surgical Wisdom Tooth Extraction (60 min) — $[Price]'),
          fact('svc-cleaning', 'Ultrasonic Teeth Cleaning & Airflow Polishing (45 min) — $[Price]'),
          fact('svc-whitening', 'In-Office Laser Teeth Whitening (60 min) — $[Price]'),
          fact('svc-veneers', 'Ceramic Veneers / Lumineers (per tooth) (60 min) — $[Price]'),
          fact(
            'svc-implant',
            'Dental Implant Placement / All-on-4/6 Restoration Consultation (30 min) — Free (or $[Price])',
          ),
          fact('svc-crown', 'Zirconia / E-max Ceramic Crown (45 min) — $[Price]'),
          fact(
            'svc-braces',
            'Metal/Ceramic Braces & Clear Aligners (Invisalign) (45 min) — $[Price]',
          ),
          fact('svc-gum', 'Gum Treatment / Vector Therapy (45 min) — $[Price]'),
          fact('svc-pediatric', 'Pediatric Dentistry Checkup & Care (30 min) — $[Price]'),
          fact('svc-emergency', 'Emergency / Acute Toothache Priority Visit (30 min) — $[Price]'),
        ]),
        section('faq', 'FAQ & Clinic Policies', [
          fact(
            'faq-hours',
            'Working Hours: [e.g., Mon–Fri 9:00 AM – 7:00 PM, Sat 10:00 AM – 4:00 PM]',
          ),
          fact('faq-insurers', 'Insurance partners: We work with [List Insurance Companies].'),
          fact(
            'faq-insurance',
            'Insurance & Policy Coverage: Standard packages typically cover exams, cleanings, and therapeutic fillings (cosmetic whitening and veneers are usually not covered). Share your insurance provider and policy number when booking, and we will verify your coverage before your visit.',
          ),
          fact(
            'faq-payment',
            'Payment & Installments: We accept cash, cards, and flexible 0% installment plans.',
          ),
          fact(
            'faq-deposit',
            'Deposit: [Optional: Add your Payment Link (Stripe, PayPal, Square, etc.) & specify if required to confirm]',
          ),
          fact(
            'faq-reschedule',
            'Rescheduling: Please notify us at least 24 hours in advance to reschedule free of charge.',
          ),
          fact('faq-address', 'Location: [Insert Clinic Address & Google Maps Link]'),
          fact(
            'faq-parking',
            'Parking: [e.g., Free patient parking available / Paid parking $[Price]/hour / Street parking only]',
          ),
        ]),
        section('offers', 'Special Offers', [
          promo(
            'offer-new-patient',
            'New Patient Offer: 15% off your first hygiene cleaning or complimentary initial consultation.',
          ),
        ]),
      ),
    },
    hy: {
      name: 'Ստոմատոլոգիական կլինիկա',
      description:
        'Անցավ պլոմբավորում, մաքրում, սպիտակեցում, իմպլանտներ, վինիրներ, բրեկետներ և մանկական ստոմատոլոգիա։',
      personaName: 'Մարի',
      greeting: 'Բարև Ձեզ։ Ես Մարին եմ ստոմատոլոգիական կլինիկայից 🦷 Ցանկանո՞ւմ եք գրանցվել։',
      fallbackMessage:
        'Շնորհակալություն։ Մեր ադմինիստրատորը շուտով կպատասխանի՝ մանրամասները հաստատելու համար։',
      services: [
        {
          name: 'Ատամնաբույժի առաջնային խորհրդատվություն և զննում',
          durationMinutes: 20,
          price: FREE,
        },
        { name: '3D ԿՏ (CT) / թվային պանորամային ռենտգեն', durationMinutes: 15, price: UNSET },
        {
          name: 'Կարիեսի անցավ բուժում և էսթետիկ պլոմբավորում',
          durationMinutes: 45,
          price: UNSET,
        },
        { name: 'Արմատախողովակների բուժում մանրադիտակով', durationMinutes: 60, price: UNSET },
        { name: 'Ատամի պարզ հեռացում', durationMinutes: 30, price: UNSET },
        { name: 'Իմաստության ատամի վիրաբուժական հեռացում', durationMinutes: 60, price: UNSET },
        {
          name: 'Ատամների պրոֆեսիոնալ ուլտրաձայնային մաքրում և Airflow',
          durationMinutes: 45,
          price: UNSET,
        },
        {
          name: 'Ատամների լազերային / կլինիկական սպիտակեցում',
          durationMinutes: 60,
          price: UNSET,
        },
        {
          name: 'Կերամիկական վինիրներ / լյումինիրներ',
          description: 'Գինը՝ 1 ատամի համար։',
          durationMinutes: 60,
          price: UNSET,
        },
        {
          name: 'Ատամնային իմպլանտի տեղադրում / All-on-4/6 խորհրդատվություն',
          durationMinutes: 30,
          price: FREE,
        },
        {
          name: 'Ցիրկոնե / E-max կերամիկական շապիկ (կորոնկա)',
          durationMinutes: 45,
          price: UNSET,
        },
        {
          name: 'Մետաղական/կերամիկական բրեկետներ և թափանցիկ էլայներներ',
          durationMinutes: 45,
          price: UNSET,
        },
        { name: 'Լնդերի բուժում (վեկտոր-թերապիա)', durationMinutes: 45, price: UNSET },
        {
          name: 'Մանկական ստոմատոլոգիական զննում և խնամք',
          durationMinutes: 30,
          price: UNSET,
        },
        {
          name: 'Սուր ատամնացավի արտահերթ ընդունելություն նույն օրը',
          durationMinutes: 30,
          price: UNSET,
        },
      ],
      kb: kb(
        section('about', 'Կլինիկայի մասին', [
          fact(
            'welcome',
            'Բարի գալուստ մեր ատամնաբուժարան։ Մենք ապահովում ենք ժամանակակից, անցավ և բարձրակարգ ստոմատոլոգիական սպասարկում՝ հոգ տանելով Ձեր հարմարավետության և առողջ ժպիտի մասին։',
          ),
        ]),
        section('team', 'Բժիշկներ և մասնագետներ', [
          fact(
            'team-1',
            'Բժիշկ [Անուն Ազգանուն] — [Մասնագիտացում, օրինակ՝ Օրթոդոնտ / Իմպլանտոլոգ]',
          ),
          fact(
            'team-2',
            'Բժիշկ [Անուն Ազգանուն] — [Մասնագիտացում, օրինակ՝ Թերապևտ / Մանկական ստոմատոլոգ]',
          ),
        ]),
        section('services', 'Ծառայություններ, տևողություն և գներ', [
          fact(
            'svc-consult',
            'Ատամնաբույժի առաջնային խորհրդատվություն և զննում (20 րոպե) — Անվճար (կամ [Գին] դրամ)',
          ),
          fact('svc-ct', '3D ԿՏ (CT) / թվային պանորամային ռենտգեն (15 րոպե) — [Գին] դրամ'),
          fact(
            'svc-filling',
            'Կարիեսի անցավ բուժում և էսթետիկ պլոմբավորում (45 րոպե) — [Գին] դրամ',
          ),
          fact('svc-root-canal', 'Արմատախողովակների բուժում մանրադիտակով (60 րոպե) — [Գին] դրամ'),
          fact('svc-extraction', 'Ատամի պարզ հեռացում (30 րոպե) — [Գին] դրամ'),
          fact('svc-wisdom', 'Իմաստության ատամի վիրաբուժական հեռացում (60 րոպե) — [Գին] դրամ'),
          fact(
            'svc-cleaning',
            'Ատամների պրոֆեսիոնալ ուլտրաձայնային մաքրում և Airflow (45 րոպե) — [Գին] դրամ',
          ),
          fact(
            'svc-whitening',
            'Ատամների լազերային / կլինիկական սպիտակեցում (60 րոպե) — [Գին] դրամ',
          ),
          fact(
            'svc-veneers',
            'Կերամիկական վինիրներ / լյումինիրներ (1 ատամ) (60 րոպե) — [Գին] դրամ',
          ),
          fact(
            'svc-implant',
            'Ատամնային իմպլանտի տեղադրում / All-on-4/6 խորհրդատվություն (30 րոպե) — Անվճար (կամ [Գին] դրամ)',
          ),
          fact('svc-crown', 'Ցիրկոնե / E-max կերամիկական շապիկ (կորոնկա) (45 րոպե) — [Գին] դրամ'),
          fact(
            'svc-braces',
            'Մետաղական/կերամիկական բրեկետներ և թափանցիկ էլայներներ (45 րոպե) — [Գին] դրամ',
          ),
          fact('svc-gum', 'Լնդերի բուժում (վեկտոր-թերապիա) (45 րոպե) — [Գին] դրամ'),
          fact('svc-pediatric', 'Մանկական ստոմատոլոգիական զննում և խնամք (30 րոպե) — [Գին] դրամ'),
          fact(
            'svc-emergency',
            'Սուր ատամնացավի արտահերթ ընդունելություն նույն օրը (30 րոպե) — [Գին] դրամ',
          ),
        ]),
        section('faq', 'Հաճախ տրվող հարցեր և կլինիկայի կանոններ', [
          fact('faq-hours', 'Աշխատանքային ժամեր․ [օրինակ՝ Երկ–Ուրբ 09:00–19:00, Շբթ 10:00–16:00]'),
          fact(
            'faq-insurers',
            'Ապահովագրական գործընկերներ․ մենք համագործակցում ենք [Նշել ապահովագրական ընկերությունները] հետ։',
          ),
          fact(
            'faq-insurance',
            'Ապահովագրություն և պոլիսի ծածկույթ․ ստանդարտ փաթեթները սովորաբար ծածկում են զննումը, մաքրումը և թերապևտիկ բուժումը (սպիտակեցումն ու վինիրները չեն ծածկվում)։ Գրանցվելիս նշեք Ձեր ապահովագրական ընկերությունն ու պոլիսի համարը, և մենք նախապես կստուգենք Ձեր ծածկույթը։',
          ),
          fact(
            'faq-payment',
            'Վճարում և ապառիկ․ ընդունում ենք կանխիկ, քարտային վճարում և 0% ապառիկ տարբերակ։',
          ),
          fact(
            'faq-deposit',
            'Նախավճար․ [Ոչ պարտադիր՝ ավելացնել Ձեր վճարման հղումը (բանկային հղում, Idram, Stripe/PayPal) և նշել՝ պարտադիր է, թե ոչ]',
          ),
          fact(
            'faq-reschedule',
            'Այցի տեղափոխում․ խնդրում ենք տեղեկացնել առնվազն 24 ժամ առաջ՝ այցն անվճար այլ օր տեղափոխելու համար։',
          ),
          fact('faq-address', 'Հասցե․ [Նշել կլինիկայի հասցեն և Google Maps հղումը]'),
          fact(
            'faq-parking',
            'Կայանատեղի․ [օրինակ՝ Առկա է անվճար կայանատեղի / Վճարովի կայանատեղի / Փողոցային կայանատեղի]',
          ),
        ]),
        section('offers', 'Հատուկ առաջարկներ', [
          promo(
            'offer-new-patient',
            'Նոր պացիենտների առաջարկ․ 15% զեղչ առաջին հիգիենիկ մաքրման համար կամ անվճար առաջնային խորհրդատվություն։',
          ),
        ]),
      ),
    },
  },
};

export const MEDICAL_DENTAL_TEMPLATES: readonly SubTemplate[] = [MEDICAL, DENTAL];
