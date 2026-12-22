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
