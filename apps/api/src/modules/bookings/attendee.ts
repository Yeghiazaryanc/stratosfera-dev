/**
 * "Booking for someone else" rules for AI bookings (pure, no I/O).
 *
 * A chat booking always belongs to the conversation's own contact (so the
 * customer can later see / reschedule / cancel it). When the customer books a
 * friend, relative or colleague, the attendee's identity lives in the booking
 * `notes` and the requester's contact must never be overwritten with it —
 * bookings read the customer name / phone from the contact, so overwriting it
 * would silently rewrite every earlier booking of that customer.
 */

/** Max length of `booking.notes` (mirrors the tool / API schemas). */
export const BOOKING_NOTES_MAX_LENGTH = 1000;

/** Default display names that carry no identity and may be replaced. */
export const PLACEHOLDER_CONTACT_NAMES: readonly string[] = ['Sandbox tester'];

export interface ContactIdentity {
  displayName: string | null;
  phone: string | null;
  email: string | null;
}

export interface Attendee {
  name: string;
  phone?: string | undefined;
}

export interface AttendeeResolution {
  /** True when the booking is for someone other than the chatting customer. */
  onBehalf: boolean;
  /**
   * True when `onBehalf` was inferred (the model put someone else's details
   * into the requester fields) rather than declared with `forSomeoneElse`.
   */
  inferred: boolean;
  /** The person attending, when `onBehalf`. */
  attendee: Attendee | null;
}

export const OWN_BOOKING: AttendeeResolution = { onBehalf: false, inferred: false, attendee: null };

export interface AttendeeInput {
  /** Requester (chatting customer) details as the model passed them. */
  customerName: string;
  customerPhone?: string | undefined;
  /** Declared attendee (`forSomeoneElse: true`). */
  attendee?: Attendee | undefined;
}

export interface ContactPatch {
  displayName?: string;
  phone?: string;
  email?: string;
}

function digits(phone: string): string {
  return phone.replace(/\D/g, '');
}

export function samePhone(a: string, b: string): boolean {
  const da = digits(a);
  return da !== '' && da === digits(b);
}

export function normalizeName(name: string): string {
  return name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase();
}

function isBlankOrPlaceholder(name: string | null): boolean {
  if (name === null || name.trim() === '') return true;
  const n = normalizeName(name);
  return PLACEHOLDER_CONTACT_NAMES.some((p) => normalizeName(p) === n);
}

/**
 * Decides whether an AI booking is for the requester or for someone else.
 *
 * - Declared attendee: stays "on behalf" unless it is clearly the requester
 *   themself — same phone (or none given) AND same name as the contact (or the
 *   requester name of this call). A parent booking a child with their own
 *   phone therefore stays on behalf.
 * - No declared attendee: inferred "on behalf" when the contact already has a
 *   phone and a different phone was passed for the customer.
 */
export function resolveAttendee(
  contact: ContactIdentity,
  input: AttendeeInput,
): AttendeeResolution {
  const { attendee } = input;
  if (attendee !== undefined) {
    const phoneMatches =
      attendee.phone === undefined ||
      (contact.phone !== null && samePhone(attendee.phone, contact.phone)) ||
      (input.customerPhone !== undefined && samePhone(attendee.phone, input.customerPhone));
    const name = normalizeName(attendee.name);
    const nameMatches =
      (contact.displayName !== null && normalizeName(contact.displayName) === name) ||
      normalizeName(input.customerName) === name;
    if (phoneMatches && nameMatches) return OWN_BOOKING;
    return { onBehalf: true, inferred: false, attendee };
  }
  if (
    contact.phone !== null &&
    input.customerPhone !== undefined &&
    !samePhone(contact.phone, input.customerPhone)
  ) {
    return {
      onBehalf: true,
      inferred: true,
      attendee: { name: input.customerName, phone: input.customerPhone },
    };
  }
  return OWN_BOOKING;
}

/**
 * Fields of the requester's contact to backfill. Only ever fills missing
 * values (a blank / placeholder name counts as missing); never overwrites a
 * non-empty name, phone or email. Inferred on-behalf bookings change nothing,
 * because the `customer*` fields then hold the attendee's details.
 */
export function aiContactPatch(
  contact: ContactIdentity,
  details: { name: string; phone?: string | undefined; email?: string | undefined },
  resolution: AttendeeResolution,
): ContactPatch {
  if (resolution.inferred) return {};
  const attendeePhone = resolution.attendee?.phone;
  const patch: ContactPatch = {};
  const name = details.name.trim();
  if (name !== '' && isBlankOrPlaceholder(contact.displayName)) patch.displayName = name;
  if (
    contact.phone === null &&
    details.phone !== undefined &&
    // Never adopt the attendee's phone as the requester's own.
    (attendeePhone === undefined || !samePhone(attendeePhone, details.phone))
  ) {
    patch.phone = details.phone;
  }
  if (contact.email === null && details.email !== undefined) patch.email = details.email;
  return patch;
}

const FRIEND_TAG_PATTERN = /\[Friend \/ Referral:[^\]]*\]/gi;

/** Single-line, tag-safe text: no control / format characters or brackets. */
function sanitizeTagText(value: string): string {
  return value
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ')
    .replace(/[[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Canonical `[Friend / Referral: <name> (<phone>)]` tag. */
export function friendTag(attendee: Attendee): string {
  const name = sanitizeTagText(attendee.name);
  const phone = attendee.phone === undefined ? '' : sanitizeTagText(attendee.phone);
  return `[Friend / Referral: ${name}${phone === '' ? '' : ` (${phone})`}]`;
}

/**
 * Booking notes for an on-behalf booking: the canonical tag first (written by
 * the backend, never left to the model), then the model's own notes without
 * any tag it may have written itself. Capped at the notes max length.
 */
export function friendNotes(attendee: Attendee, notes?: string): string {
  const tag = friendTag(attendee);
  const rest = (notes ?? '').replace(FRIEND_TAG_PATTERN, '').trim();
  return (rest === '' ? tag : `${tag}\n${rest}`).slice(0, BOOKING_NOTES_MAX_LENGTH);
}
