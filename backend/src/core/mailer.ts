import nodemailer from 'nodemailer';
import type { Logger } from 'pino';
import type { Env } from '../config/env.js';

export interface Mailer {
  sendPasswordReset(to: string, resetLink: string): Promise<void>;
}

/**
 * Nodemailer-backed mailer. Without SMTP_HOST the reset link is written to the log
 * (development fallback); in production an unconfigured SMTP logs a warning without the link.
 */
export function createMailer(env: Env, logger: Logger): Mailer {
  if (!env.SMTP_HOST) {
    return {
      async sendPasswordReset(to, resetLink) {
        if (env.NODE_ENV === 'production') {
          logger.warn('SMTP is not configured; password reset email was not sent');
        } else {
          logger.info({ to, resetLink }, 'SMTP not configured; password reset link');
        }
      },
    };
  }
  const transport = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_PORT === 465,
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS ?? '' } : undefined,
  });
  return {
    async sendPasswordReset(to, resetLink) {
      await transport.sendMail({
        from: env.SMTP_FROM,
        to,
        subject: 'Reset your ITAM password',
        text: `A password reset was requested for your account.\n\nUse this link within 60 minutes:\n${resetLink}\n\nIf you did not request this, ignore this email.`,
      });
    },
  };
}
