/**
 * Takes names and contact details out of free text before it leaves the server. The AI login
 * cannot read the columns that hold them; this is for what people typed into notes and messages.
 * It finds what is on record and what looks like a number, address or link. It cannot find a name
 * nobody has recorded, which is why each company has to agree first.
 */
export interface KnownDetails {
  /** The customer or lead the text is about. */
  names: string[];
  /** Everybody else on record: contacts and staff. */
  people: string[];
  phones: string[];
  emails: string[];
  addresses: string[];
}

const LINK = /\b(?:https?:\/\/|www\.)\S+/giu;
const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.\p{L}{2,}/giu;
/** Seven digits or more, however they are grouped, in any script. */
const NUMBER = /\+?\p{Nd}(?:[\s().\-/]{0,2}\p{Nd}){6,}/gu;

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** The whole name, then its longer words, since people write "Mr Hassan" for "Hassan Trading". */
const nameParts = (name: string) => [name.trim(), ...name.split(/[\s,.&/()-]+/u).filter((w) => [...w].length >= 4)];

function replaceAll(text: string, terms: string[], label: string): string {
  const unique = [...new Set(terms.map((t) => t.trim()).filter((t) => [...t].length >= 3))].sort((a, b) => b.length - a.length);
  if (!unique.length) return text;
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(?:${unique.map((t) => escape(t).replace(/\s+/g, '\\s+')).join('|')})(?![\\p{L}\\p{N}])`, 'giu');
  return text.replace(pattern, label);
}

export function redact(text: string, known: KnownDetails): string {
  let result = text.replace(LINK, '[LINK]').replace(EMAIL, '[EMAIL]');
  result = replaceAll(result, known.emails, '[EMAIL]');
  result = replaceAll(result, known.addresses, '[ADDRESS]');
  result = replaceAll(result, known.names.flatMap(nameParts), '[CUSTOMER]');
  result = replaceAll(result, known.people.flatMap(nameParts), '[PERSON]');
  result = replaceAll(result, known.phones, '[NUMBER]');
  return result.replace(NUMBER, '[NUMBER]');
}

/** Whether a text holds something that was taken out on the way in, and so cannot come from the data. */
export const holdsContactDetails = (text: string) => [LINK, EMAIL, NUMBER].some((pattern) => new RegExp(pattern.source, 'iu').test(text));
