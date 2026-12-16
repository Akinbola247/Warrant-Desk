/**
 * Outgoing email over SMTP, so any provider works (Postmark, Resend, SES,
 * Mailgun all offer SMTP). Unconfigured, `send` refuses.
 */
import nodemailer from 'nodemailer';

export interface Mail {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export interface Mailer {
  readonly configured: boolean;
  send(m: Mail): Promise<void>;
}

export class NotConfigured extends Error {
  constructor(what: string) {
    super(`${what} is not configured on this server`);
  }
}

export function smtpMailer(cfg?: { url: string; from: string }): Mailer {
  if (!cfg) {
    return {
      configured: false,
      send: async () => {
        throw new NotConfigured('email');
      },
    };
  }
  const transport = nodemailer.createTransport(cfg.url);
  return {
    configured: true,
    send: async (m) => {
      await transport.sendMail({ from: cfg.from, to: m.to, subject: m.subject, text: m.text, html: m.html });
    },
  };
}
