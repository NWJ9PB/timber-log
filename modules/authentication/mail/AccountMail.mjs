import nodemailer from 'nodemailer';
import { defaultWorkspaceName } from '../../../config/workspace.mjs';

export function createSmtpSender(value, from) {
  let url;
  try { url = new URL(value); } catch { throw new Error('SMTP_URL must be a valid SMTP URL'); }
  if (!['smtp:', 'smtps:'].includes(url.protocol) || !url.hostname || !from || /[\r\n]/.test(from)) {
    throw new Error('Configure SMTP_URL and MAIL_FROM for email delivery');
  }
  const secure = url.protocol === 'smtps:';
  const options = { host: url.hostname, port: Number(url.port || (secure ? 465 : 587)), secure, requireTLS: !secure,
    connectionTimeout: 5000, greetingTimeout: 5000, socketTimeout: 10_000 };
  if (url.username || url.password) {
    try { options.auth = { user: decodeURIComponent(url.username), pass: decodeURIComponent(url.password) }; }
    catch { throw new Error('SMTP URL credentials contain invalid escapes'); }
  }
  const transport = nodemailer.createTransport(options);
  return async ({ to, subject, text }) => {
    const result = await transport.sendMail({ from, to, subject, text, disableFileAccess: true, disableUrlAccess: true });
    if (!result.accepted.length) throw new Error('SMTP server did not accept the message');
  };
}

export function createMailer({ deliver, preview, clock = Date.now, sharedInbox }) {
  const inboxes = new Map();
  const clean = () => {
    for (const [nonce, messages] of inboxes) {
      const active = messages.filter(message => message.expiresAt > clock());
      if (active.length) inboxes.set(nonce, active); else inboxes.delete(nonce);
    }
  };
  return {
    list(nonce) { if (sharedInbox) return sharedInbox.list(nonce); clean(); return inboxes.get(nonce) ?? []; },
    async send(kind, issue, { origin, nonce, name = defaultWorkspaceName }) {
      if (!issue) return;
      const verification = kind === 'verify';
      const invite = kind === 'invite';
      const subject = verification ? 'Verify your email address' : invite ? 'Accept your account invitation' : 'Reset your password';
      const path = `${verification ? '/verify-email' : '/reset-password'}?token=${encodeURIComponent(issue.token)}`;
      const url = new URL(path, origin).href;
      const message = { kind, to: issue.email, subject, path, url,
        text: `${name}\n\n${subject}:\n${url}\n\n${verification || invite ? 'This link expires in 24 hours.' : 'This link expires in 30 minutes.'} If you did not request it, you can ignore this message.`,
        expiresAt: clock() + (verification || invite ? 24 * 60 : 30) * 60 * 1000 };
      if (preview && nonce && sharedInbox) sharedInbox.add(nonce, message);
      else if (preview && nonce) {
        clean();
        if (inboxes.size >= 128 && !inboxes.has(nonce)) inboxes.delete(inboxes.keys().next().value);
        inboxes.set(nonce, [message, ...(inboxes.get(nonce) ?? [])].slice(0, 8));
      }
      if (deliver) await deliver(message);
    },
  };
}