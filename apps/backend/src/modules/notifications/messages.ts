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
