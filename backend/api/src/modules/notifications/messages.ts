import type { Mail } from './mailer.js';

/** Tokens travel in the URL fragment, which browsers do not send to servers or proxies. */
export const signupMail = (to: string, baseUrl: string, token: string): Mail => ({
  to,
  subject: 'Confirm your Core Field account',
  text: `Confirm your email to create your company workspace:\n\n${baseUrl}/verify-signup#token=${token}\n\nThe link works for 24 hours.`,
});

export const invitationMail = (to: string, baseUrl: string, token: string): Mail => ({
  to,
  subject: 'You have been invited to Core Field',
  text: `Set your password to join your team:\n\n${baseUrl}/accept-invitation#token=${token}\n\nThe link works for 72 hours.`,
});

export const passwordResetMail = (to: string, baseUrl: string, token: string): Mail => ({
  to,
  subject: 'Reset your Core Field password',
  text: `Choose a new password:\n\n${baseUrl}/reset-password#token=${token}\n\nThe link works for 1 hour. If you did not ask for this, ignore this email.`,
});

/** English and Arabic together: the customer has chosen neither yet. */
export const portalLinkMail = (to: string, company: string, url: string, until: string): Mail => ({
  to,
  subject: `Your ${company} customer portal`,
  text: `See your jobs, approve work and read your reports:\n\n${url}\n\nThe link works until ${until}. Anyone who has it can act for you, so do not forward it.\n\nتابع طلباتك ووافق على الأعمال واطّلع على التقارير من الرابط أعلاه. لا تُعِد توجيه هذه الرسالة.`,
});

/** English and Arabic together, like the portal link. The amount is what is still owed when it is sent. */
export const invoiceReminderMail = (r: {
  to: string; company: string; number: string; dueOn: string; amount: string; overdue: boolean;
}): Mail => ({
  to: r.to,
  subject: `${r.company}: invoice ${r.number} ${r.overdue ? 'is overdue' : 'is due'}`,
  text: `Invoice ${r.number} from ${r.company} ${r.overdue ? 'was' : 'is'} due on ${r.dueOn}. Still to pay: ${r.amount}.\n\nIf you have already paid, please ignore this email.\n\nالفاتورة رقم ${r.number} من ${r.company} مستحقة بتاريخ ${r.dueOn}. المبلغ المتبقي: ${r.amount}. إذا كنت قد دفعت بالفعل فتجاهل هذه الرسالة.`,
});

export const escalationMail = (e: {
  to: string; baseUrl: string; jobId: string; number: string; target: 'response' | 'resolution'; percent: number; dueAt: Date; timezone: string;
}): Mail => {
  const due = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: e.timezone }).format(e.dueAt);
  const what = e.target === 'response' ? 'be started' : 'be completed';
  return {
    to: e.to,
    subject: `Job ${e.number}: ${e.percent >= 100 ? 'SLA time is over' : `${e.percent}% of the SLA time is used`}`,
    text: `Job ${e.number} has to ${what} by ${due}. ${e.percent >= 100 ? 'That time has passed.' : `${e.percent}% of the time is used.`}\n\n${e.baseUrl}/jobs/${e.jobId}`,
  };
};
