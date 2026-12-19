import { describe, expect, it } from 'vitest';
import {
  type ContactIdentity,
  OWN_BOOKING,
  aiContactPatch,
  friendNotes,
  resolveAttendee,
} from '../modules/bookings/attendee';

const ARMEN: ContactIdentity = {
  displayName: 'Արմեն Թեստ',
  phone: '+37491000001',
  email: null,
};
const FRESH_SANDBOX: ContactIdentity = { displayName: 'Sandbox tester', phone: null, email: null };

describe('resolveAttendee', () => {
  it('treats a plain booking with the same phone as the requester own booking', () => {
    expect(
      resolveAttendee(ARMEN, { customerName: 'Armen', customerPhone: '+374 91 000 001' }),
    ).toEqual(OWN_BOOKING);
  });

  it('keeps a declared friend booking on behalf', () => {
    expect(
      resolveAttendee(ARMEN, {
        customerName: 'Արմեն Թեստ',
        customerPhone: '+37491000001',
        attendee: { name: 'Դավիթ', phone: '+37491000002' },
      }),
    ).toEqual({
      onBehalf: true,
      inferred: false,
      attendee: { name: 'Դավիթ', phone: '+37491000002' },
    });
  });

  it('keeps a parent booking a child with the parent own phone on behalf', () => {
    const r = resolveAttendee(ARMEN, {
      customerName: 'Արմեն Թեստ',
      attendee: { name: 'Անի', phone: '+37491000001' },
    });
    expect(r.onBehalf).toBe(true);
    expect(r.inferred).toBe(false);
  });

  it('collapses a declared attendee that is the requester (same phone and name)', () => {
    expect(
      resolveAttendee(ARMEN, {
        customerName: 'Արմեն Թեստ',
        attendee: { name: '  արմեն   թեստ ', phone: '+37491000001' },
      }),
    ).toEqual(OWN_BOOKING);
    // No phone given: the name alone decides.
    expect(
      resolveAttendee(ARMEN, { customerName: 'Armen', attendee: { name: 'Արմեն Թեստ' } }),
    ).toEqual(OWN_BOOKING);
  });

  it('infers on-behalf when the model puts another phone into the customer fields', () => {
    expect(
      resolveAttendee(ARMEN, { customerName: 'Դավիթ', customerPhone: '+37491000002' }),
    ).toEqual({
      onBehalf: true,
      inferred: true,
      attendee: { name: 'Դավիթ', phone: '+37491000002' },
    });
  });

  it('cannot infer anything while the contact has no phone yet', () => {
    expect(
      resolveAttendee(FRESH_SANDBOX, { customerName: 'Armen', customerPhone: '+37491000001' }),
    ).toEqual(OWN_BOOKING);
  });
});

describe('aiContactPatch', () => {
  it('backfills a placeholder name and missing phone / email on an own booking', () => {
    expect(
      aiContactPatch(
        FRESH_SANDBOX,
        { name: 'Արմեն Թեստ', phone: '+37491000001', email: 'a@example.com' },
        OWN_BOOKING,
      ),
    ).toEqual({ displayName: 'Արմեն Թեստ', phone: '+37491000001', email: 'a@example.com' });
  });

  it('never overwrites a non-empty name or phone', () => {
    expect(
      aiContactPatch(ARMEN, { name: 'Somebody Else', phone: '+37499999999' }, OWN_BOOKING),
    ).toEqual({});
  });

  it('returns an empty patch for an inferred on-behalf booking (customer fields hold the attendee)', () => {
    const contact: ContactIdentity = { ...ARMEN, email: null };
    const resolution = resolveAttendee(contact, {
      customerName: 'Դավիթ',
      customerPhone: '+37491000002',
    });
    expect(resolution.inferred).toBe(true);
    expect(
      aiContactPatch(
        contact,
        { name: 'Դավիթ', phone: '+37491000002', email: 'davit@example.com' },
        resolution,
      ),
    ).toEqual({});
  });

  it('on a declared friend booking, backfills only the requester own data, never the attendee phone', () => {
    const resolution = {
      onBehalf: true,
      inferred: false,
      attendee: { name: 'Դավիթ', phone: '+37491000002' },
    };
    expect(
      aiContactPatch(FRESH_SANDBOX, { name: 'Արմեն', phone: '+37491000002' }, resolution),
    ).toEqual({ displayName: 'Արմեն' });
    expect(
      aiContactPatch(FRESH_SANDBOX, { name: 'Արմեն', phone: '+37491000001' }, resolution),
    ).toEqual({ displayName: 'Արմեն', phone: '+37491000001' });
  });
});

describe('friendNotes', () => {
  it('writes the canonical tag deterministically', () => {
    expect(friendNotes({ name: 'Դավիթ', phone: '+37491000002' })).toBe(
      '[Friend / Referral: Դավիթ (+37491000002)]',
    );
    expect(friendNotes({ name: 'Դավիթ' })).toBe('[Friend / Referral: Դավիթ]');
  });

  it('replaces a tag the model wrote and keeps its other notes', () => {
    expect(
      friendNotes(
        { name: 'Դավիթ', phone: '+37491000002' },
        '[Friend / Referral: David] prefers a quiet chair',
      ),
    ).toBe('[Friend / Referral: Դավիթ (+37491000002)]\nprefers a quiet chair');
  });

  it('strips newlines, control characters and brackets from attendee data', () => {
    expect(friendNotes({ name: 'Dav\nit]\u0000 [x\u202E', phone: '+3749\r1000002' })).toBe(
      '[Friend / Referral: Dav it x (+3749 1000002)]',
    );
  });

  it('caps the notes at 1000 characters', () => {
    const notes = friendNotes({ name: 'Դավիթ' }, 'x'.repeat(2000));
    expect(notes).toHaveLength(1000);
    expect(notes.startsWith('[Friend / Referral: Դավիթ]\n')).toBe(true);
  });
});
