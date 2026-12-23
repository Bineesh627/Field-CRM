/**
 * What the bot says. A menu, not a model: it can show a customer their own open jobs, pass on a
 * request for service and fetch a person. It has no way to approve, pay or change anything.
 */
import type { BotState, StatusCategory } from '@core-field/validation';

/** How long the bot remembers where it was, and stays quiet after a person took over. */
export const SESSION_MS = 12 * 3_600_000;

export type Language = 'en' | 'ar';
export type BotAction = 'show_jobs' | 'create_request' | 'fetch_person' | 'opt_out' | 'opt_in';

export interface BotStep {
  state: BotState;
  language: Language;
  say: Array<'menu' | 'describe' | 'person' | 'unknown_sender' | 'opted_out' | 'opted_in' | 'not_understood' | 'text_only'>;
  action?: BotAction;
}

const DIGITS = '٠١٢٣٤٥٦٧٨٩';
const normal = (text: string) => text.trim().toLowerCase().replace(/[٠-٩]/g, (d) => String(DIGITS.indexOf(d))).replace(/[.!؟?،,]+$/, '');

const WORDS = {
  stop: ['stop', 'unsubscribe', 'إيقاف', 'ايقاف', 'توقف'],
  start: ['start', 'subscribe', 'ابدأ', 'اشتراك'],
  menu: ['0', 'menu', 'back', 'القائمة', 'رجوع'],
  greeting: ['hi', 'hello', 'مرحبا', 'السلام عليكم'],
  jobs: ['1', 'status', 'my jobs', 'الحالة', 'طلباتي'],
  request: ['2', 'service', 'request', 'خدمة', 'طلب خدمة'],
  person: ['3', 'person', 'agent', 'help', 'human', 'موظف', 'مساعدة'],
};
const is = (kind: keyof typeof WORDS, text: string) => WORDS[kind].includes(text);

export const languageOf = (text: string | null, before: Language | null): Language =>
  text && /[\u0600-\u06ff]/.test(text.replace(/[٠-٩]/g, '')) ? 'ar' : text && /[a-z]{2,}/i.test(text) ? 'en' : (before ?? 'en');

/** Opting out and in again works for everybody, whatever the bot's settings. */
export function consentWord(text: string | null): 'opt_out' | 'opt_in' | null {
  const said = normal(text ?? '');
  return is('stop', said) ? 'opt_out' : is('start', said) ? 'opt_in' : null;
}

export function nextStep(
  session: { state: BotState; language: Language } | null, text: string | null, knownCustomer: boolean,
): BotStep | null {
  const language = languageOf(text, session?.language ?? null);
  const said = normal(text ?? '');
  if (!knownCustomer) {
    // Said once. After that a person answers, and the bot tells a stranger nothing.
    return session?.state === 'person' ? null : { state: 'person', language, say: ['unknown_sender'], action: 'fetch_person' };
  }
  // Between two people, a greeting is just a greeting. Only asking for the menu brings the bot back.
  if (session?.state === 'person' && !is('menu', said)) return null;
  if (session?.state === 'describe_request' && !is('menu', said)) {
    return text && said.length > 1
      ? { state: 'menu', language, say: [], action: 'create_request' }
      : { state: 'describe_request', language, say: ['text_only'] };
  }
  if (is('jobs', said)) return { state: 'menu', language, say: [], action: 'show_jobs' };
  if (is('request', said)) return { state: 'describe_request', language, say: ['describe'] };
  if (is('person', said)) return { state: 'person', language, say: ['person'], action: 'fetch_person' };
  return { state: 'menu', language, say: session && !is('menu', said) && !is('greeting', said) ? ['not_understood', 'menu'] : ['menu'] };
}

const T = {
  menu: [
    'How can we help?\n1. Status of my jobs\n2. Request a service\n3. Talk to a person',
    'كيف يمكننا مساعدتك؟\n1. حالة أوامر العمل\n2. طلب خدمة\n3. التحدث إلى موظف',
  ],
  describe: ['Please describe in one message what you need. Send 0 to go back.', 'يرجى وصف ما تحتاجه في رسالة واحدة. أرسل 0 للرجوع.'],
  person: ['Thank you. A colleague will answer you here.', 'شكرًا لك. سيجيبك أحد الزملاء هنا.'],
  unknown_sender: [
    'Thank you for your message. We could not match this number to a customer, so a colleague will answer you here.',
    'شكرًا لرسالتك. لم نتمكن من ربط هذا الرقم بأحد العملاء، لذلك سيجيبك أحد الزملاء هنا.',
  ],
  opted_out: ['You will receive no more messages from us. Send START to receive messages about your requests, jobs and appointments again.', 'لن تصلك رسائل أخرى منا. أرسل "ابدأ" لتصلك من جديد رسائل بشأن طلباتك وأوامر العمل والمواعيد.'],
  opted_in: ['You will receive messages about your requests, jobs and appointments again. Send STOP to end them.', 'ستصلك من جديد رسائل بشأن طلباتك وأوامر العمل والمواعيد. أرسل "إيقاف" لإيقافها.'],
  not_understood: ['Sorry, I did not understand that.', 'عذرًا، لم أفهم ذلك.'],
  text_only: ['Please describe it in words.', 'يرجى الوصف كتابةً.'],
  no_jobs: ['You have no open jobs.', 'ليس لديك أوامر عمل مفتوحة.'],
  not_scheduled: ['not scheduled yet', 'لم يُحدد موعد بعد'],
  too_many: ['You have sent several requests already. A colleague will answer you here.', 'لقد أرسلت عدة طلبات بالفعل. سيجيبك أحد الزملاء هنا.'],
} as const satisfies Record<string, readonly [string, string]>;

const STATUS: Record<StatusCategory, readonly [string, string]> = {
  pending: ['Received', 'تم الاستلام'],
  accepted: ['Accepted', 'مقبول'],
  en_route: ['On the way', 'في الطريق'],
  on_site: ['On site', 'في الموقع'],
  in_progress: ['Work in progress', 'العمل جارٍ'],
  done: ['Finished', 'منجز'],
  cancelled: ['Cancelled', 'ملغى'],
};

const pick = (language: Language, [en, ar]: readonly [string, string]) => (language === 'ar' ? ar : en);
export const say = (language: Language, key: keyof typeof T) => pick(language, T[key]);
export const requestReceived = (language: Language, number: string) =>
  pick(language, [`Thank you. Your request number is ${number}. We will contact you.`, `شكرًا لك. رقم طلبك هو ${number}. سنتواصل معك.`]);

export function jobLines(
  language: Language, timezone: string, jobs: Array<{ number: string; category: StatusCategory; startsAt: Date | null }>,
): string {
  if (!jobs.length) return say(language, 'no_jobs');
  const format = new Intl.DateTimeFormat(language === 'ar' ? 'ar-u-nu-latn' : 'en-GB', { timeZone: timezone, dateStyle: 'medium', timeStyle: 'short' });
  return jobs.map((j) => `#${j.number}: ${pick(language, STATUS[j.category])}, ${j.startsAt ? format.format(j.startsAt) : say(language, 'not_scheduled')}`).join('\n');
}
