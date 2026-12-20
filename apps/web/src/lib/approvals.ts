import type { EmailSendArgs, Integration } from './types';

/** Safely reads the email.send canonical args from an approval card. */
export function emailArgsFromCanonical(args: Record<string, unknown>): EmailSendArgs | null {
  const accountId = args.account_id;
  const to = args.to;
  const subject = args.subject;
  const body = args.body;
  if (typeof accountId !== 'string' || typeof subject !== 'string' || typeof body !== 'string') return null;
  if (!Array.isArray(to) || !to.every((item): item is string => typeof item === 'string')) return null;
  return { account_id: accountId, to, subject, body };
}

/** IMAP accounts that are allowed to send mail and are currently usable. */
export function eligibleEmailAccounts(items: Integration[]): Integration[] {
  return items.filter(
    (account) =>
      account.connector_type === 'imap' &&
      account.scopes.includes('smtp:send') &&
      (account.status === 'active' || account.status === 'degraded'),
  );
}

const EMAIL_RE = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;

/** Splits a comma/semicolon/newline separated list of addresses. */
export function parseEmailList(raw: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of raw.split(/[,;\n]+/)) {
    const email = part.trim();
    if (!email) continue;
    const key = email.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(email);
  }
  return result;
}

export function invalidEmails(emails: string[]): string[] {
  return emails.filter((email) => !EMAIL_RE.test(email));
}
