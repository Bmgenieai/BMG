/**
 * Brevo API helper for BMGenie CRM cold email + contact sync.
 * Enabled when BREVO_ENABLED=true and BREVO_API_KEY is set.
 */
import { LEAD_SOURCES } from './permissions.js';
import { db } from '../db.js';

const BREVO_API = 'https://api.brevo.com/v3';

export function brevoEnabled() {
  return (
    process.env.BREVO_ENABLED === 'true' &&
    Boolean((process.env.BREVO_API_KEY || '').trim())
  );
}

function apiKey() {
  return (process.env.BREVO_API_KEY || '').trim();
}

function defaultListId() {
  const raw = (process.env.BREVO_LIST_ID || '').trim();
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function senderConfig() {
  const senderEmail = (process.env.BREVO_SENDER_EMAIL || '').trim();
  const senderName = (process.env.BREVO_SENDER_NAME || 'BMGenie Sales').trim();
  if (!senderEmail) {
    throw new Error('BREVO_SENDER_EMAIL is required');
  }
  return { email: senderEmail, name: senderName };
}

function assertEnabled() {
  if (!brevoEnabled()) {
    const err = new Error('Brevo is not enabled (set BREVO_ENABLED=true and BREVO_API_KEY)');
    err.code = 'BREVO_DISABLED';
    throw err;
  }
}

/** @param {string} path @param {RequestInit} [options] */
export async function brevoFetch(path, options = {}) {
  assertEnabled();
  const res = await fetch(`${BREVO_API}${path}`, {
    ...options,
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      'api-key': apiKey(),
      ...(options.headers || {}),
    },
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { message: text };
  }
  if (!res.ok) {
    const err = new Error(data?.message || `Brevo error ${res.status}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

export function firstName(fullName) {
  const n = (fullName || '').trim();
  if (!n || n.includes('@')) return 'there';
  return n.split(/\s+/)[0] || n;
}

export const VALID_MERGE_TAGS = [
  'name',
  'first_name',
  'firstName',
  'company',
  'company_name',
  'companyName',
  'country',
  'email',
  'source',
  'source_label',
  'sender_name',
  'sender_email',
];

const VALID_MERGE_TAG_SET = new Set(VALID_MERGE_TAGS);

/** Return array of unknown/misspelled merge tags like {{frist_name}} found in text. */
export function findInvalidMergeTags(text) {
  if (!text) return [];
  const invalid = new Set();
  const re = /\{\{\s*([^}]+?)\s*\}\}/g;
  let m;
  while ((m = re.exec(String(text))) !== null) {
    const rawKey = m[1].trim();
    if (!VALID_MERGE_TAG_SET.has(rawKey)) {
      invalid.add(`{{${rawKey}}}`);
    }
  }
  return [...invalid];
}

/**
 * Merge {{tags}} in cold email copy.
 * @param {string} text
 * @param {{ name?: string, company?: string, country?: string, source?: string, email?: string }} lead
 * @param {{ name?: string, email?: string }} [sender]
 */
export function applyMergeTags(text, lead, sender) {
  const sourceLabel = LEAD_SOURCES[lead.source]?.label || lead.source || '';
  const first = firstName(lead.name);
  const company = lead.company || 'your studio';
  const tags = {
    name: lead.name || 'there',
    first_name: first,
    firstName: first,
    company,
    company_name: company,
    companyName: company,
    country: lead.country || '',
    email: lead.email || '',
    source: lead.source || '',
    source_label: sourceLabel,
    sender_name: sender?.name || process.env.BREVO_SENDER_NAME || 'BMGenie Sales',
    sender_email: sender?.email || process.env.BREVO_SENDER_EMAIL || '',
  };
  return String(text).replace(/\{\{\s*(\w+)\s*\}\}/g, (_, key) => tags[key] ?? '');
}

/** Built-in cold email templates keyed by lead source (or general). */
export const COLD_EMAIL_TEMPLATES = [
  {
    id: 'signup_intro',
    label: 'Signup — no listing yet',
    sources: ['signup_no_listing'],
    subject: '{{first_name}}, quick question about your BMGenie account',
    htmlContent: `<p>Hi {{first_name}},</p>
<p>I noticed you signed up for BMGenie but haven't created a listing yet. Many real-estate photographers tell us they weren't sure where to start.</p>
<p>We can walk you through your first AI-enhanced listing in about 5 minutes — would a quick call this week work?</p>
<p>Best,<br>{{sender_name}}<br>BMGenie Sales</p>`,
    textContent: `Hi {{first_name}},

I noticed you signed up for BMGenie but haven't created a listing yet. Many real-estate photographers tell us they weren't sure where to start.

We can walk you through your first AI-enhanced listing in about 5 minutes — would a quick call this week work?

Best,
{{sender_name}}
BMGenie Sales`,
  },
  {
    id: 'free_credit_nudge',
    label: 'Free credit — no purchase',
    sources: ['free_credit_no_purchase'],
    subject: '{{first_name}}, how did your first BMGenie listing go?',
    htmlContent: `<p>Hi {{first_name}},</p>
<p>You used your free listing credit on BMGenie — we'd love to hear how it went.</p>
<p>If you're posting regularly, our Professional pack (29 listings) saves most US &amp; EU studios time and money vs. one-off edits.</p>
<p>Reply here or book a 10-min demo and we'll show you the workflow.</p>
<p>Cheers,<br>{{sender_name}}</p>`,
    textContent: `Hi {{first_name}},

You used your free listing credit on BMGenie — we'd love to hear how it went.

If you're posting regularly, our Professional pack (29 listings) saves most US & EU studios time and money vs. one-off edits.

Reply here or book a 10-min demo and we'll show you the workflow.

Cheers,
{{sender_name}}`,
  },
  {
    id: 'winback_repurchase',
    label: 'Win-back — credits depleted',
    sources: ['purchased_no_repurchase'],
    subject: '{{first_name}}, ready for your next BMGenie pack?',
    htmlContent: `<p>Hi {{first_name}},</p>
<p>Your BMGenie listing credits have run out — hope the last batch helped you win more listings.</p>
<p>We can renew your pack or suggest a plan that fits {{company}}'s volume. Want us to hold a Starter or Professional slot for you?</p>
<p>Best,<br>{{sender_name}}</p>`,
    textContent: `Hi {{first_name}},

Your BMGenie listing credits have run out — hope the last batch helped you win more listings.

We can renew your pack or suggest a plan that fits your studio's volume. Want us to hold a Starter or Professional slot for you?

Best,
{{sender_name}}`,
  },
  {
    id: 'meta_intro',
    label: 'Meta / CSV lead intro',
    sources: ['csv_import', 'manual', 'telesales'],
    subject: 'BMGenie for {{company}} — AI listing photos',
    htmlContent: `<p>Hi {{first_name}},</p>
<p>I'm reaching out from BMGenie — we help real-estate media teams deliver HDR-quality listing photos with AI, fast.</p>
<p>Studios in {{country}} typically start with a free listing credit, then scale on pay-as-you-go packs from $16.</p>
<p>Open to a quick intro call?</p>
<p>{{sender_name}}<br>BMGenie Sales</p>`,
    textContent: `Hi {{first_name}},

I'm reaching out from BMGenie — we help real-estate media teams deliver HDR-quality listing photos with AI, fast.

Studios typically start with a free listing credit, then scale on pay-as-you-go packs from $16.

Open to a quick intro call?

{{sender_name}}
BMGenie Sales`,
  },
  {
    id: 'general_followup',
    label: 'General follow-up',
    sources: ['*'],
    subject: 'Following up — BMGenie',
    htmlContent: `<p>Hi {{first_name}},</p>
<p>Just following up on BMGenie — happy to answer questions about AI listing enhancement for {{company}}.</p>
<p>Let me know if you'd like a short demo.</p>
<p>Best,<br>{{sender_name}}</p>`,
    textContent: `Hi {{first_name}},

Just following up on BMGenie — happy to answer questions about AI listing enhancement.

Let me know if you'd like a short demo.

Best,
{{sender_name}}`,
  },
];

export function getTemplatesForSource(source) {
  const specific = COLD_EMAIL_TEMPLATES.filter(
    (t) => t.sources.includes('*') === false && t.sources.includes(source),
  );
  const general = COLD_EMAIL_TEMPLATES.filter((t) => t.sources.includes('*'));
  return [...specific, ...general];
}

export function getTemplateById(id) {
  if (!id) return null;
  try {
    const row = db
      .prepare(`SELECT * FROM email_templates WHERE id = ?`)
      .get(id);
    if (row) {
      return {
        id: row.id,
        label: row.name,
        name: row.name,
        subject: row.subject,
        htmlContent: row.html_content || '',
        textContent: row.text_content || '',
      };
    }
  } catch {
    /* fallback to built-in */
  }
  return COLD_EMAIL_TEMPLATES.find((t) => t.id === id) || null;
}

/** Subdomain that receives reply mail via Brevo Inbound Parsing (e.g. reply.bmgenie.ai). */
export function replyDomain() {
  return (process.env.BREVO_REPLY_DOMAIN || '').trim().toLowerCase() || null;
}

/** Reply-To address that encodes the CRM lead id for inbound matching. */
export function replyToForLead(leadId) {
  const domain = replyDomain();
  if (!domain || !leadId) return null;
  return {
    email: `lead-${leadId}@${domain}`,
    name: process.env.BREVO_SENDER_NAME || 'BMGenie Sales',
  };
}

/**
 * Opt-in only: lead-<id>@reply… aliases look like phishing when From is @bmgenie.ai.
 * Default is Reply-To = From (replies land on the sending mailbox → IMAP sync).
 */
export function leadReplyAliasEnabled() {
  return ['1', 'true', 'yes', 'on'].includes(
    String(process.env.BREVO_LEAD_REPLY_ALIAS || '')
      .trim()
      .toLowerCase(),
  );
}

function htmlToPlainText(html) {
  return String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<\/div>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/\r/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

/**
 * @param {{
 *   toEmail: string,
 *   toName?: string,
 *   subject: string,
 *   htmlContent?: string,
 *   textContent?: string,
 *   leadId?: string,
 *   tags?: string[],
 *   headers?: Record<string, string>,
 *   replyTo?: { email: string, name?: string } | null,
 *   sender?: { email: string, name?: string } | null,
 *   skipListUnsubscribe?: boolean,
 * }} opts
 */
export async function sendTransactionalEmail(opts) {
  assertEnabled();
  const sender =
    opts.sender?.email
      ? {
          email: String(opts.sender.email).trim(),
          name: String(opts.sender.name || opts.sender.email).trim(),
        }
      : senderConfig();
  const tags = [...(opts.tags || [])];
  if (opts.leadId) tags.push(`crm-lead-${opts.leadId}`);

  const textContent =
    (opts.textContent && String(opts.textContent).trim()) ||
    (opts.htmlContent ? htmlToPlainText(opts.htmlContent) : '') ||
    opts.subject;

  const body = {
    sender,
    to: [{ email: opts.toEmail, name: opts.toName || undefined }],
    subject: opts.subject,
    htmlContent: opts.htmlContent || undefined,
    textContent,
  };
  if (tags.length) body.tags = [...new Set(tags)];
  if (opts.leadId) {
    body.params = { CRM_LEAD_ID: opts.leadId };
  }

  // Deliverability: keep Reply-To on the same address as From unless explicitly overridden.
  // lead-*@reply… is opt-in via BREVO_LEAD_REPLY_ALIAS=true (hurts inbox placement).
  let replyTo = null;
  if (opts.replyTo === null) {
    replyTo = null;
  } else if (opts.replyTo?.email) {
    replyTo = {
      email: String(opts.replyTo.email).trim(),
      name: String(opts.replyTo.name || opts.replyTo.email).trim(),
    };
  } else if (leadReplyAliasEnabled() && opts.leadId) {
    const rt = replyToForLead(opts.leadId);
    if (rt) {
      rt.name = sender.name || rt.name;
      replyTo = rt;
    }
  } else {
    replyTo = { email: sender.email, name: sender.name };
  }
  if (replyTo) body.replyTo = replyTo;

  const headers = {};
  if (!opts.skipListUnsubscribe && sender.email) {
    // mailto-only (no fake One-Click URL). Helps bulk-sender checks without a landing page.
    headers['List-Unsubscribe'] = `<mailto:${sender.email}?subject=unsubscribe>`;
  }
  if (opts.headers && typeof opts.headers === 'object') {
    for (const [k, v] of Object.entries(opts.headers)) {
      if (v != null && String(v).trim()) headers[k] = String(v);
    }
  }
  if (Object.keys(headers).length) body.headers = headers;

  return brevoFetch('/smtp/email', { method: 'POST', body: JSON.stringify(body) });
}

/**
 * Create or update a Brevo contact and optionally add to list(s).
 * @param {{ email: string, name?: string, phone?: string, company?: string, country?: string, leadId?: string, source?: string, listIds?: number[] }} opts
 */
export async function upsertContact(opts) {
  assertEnabled();
  const listIds = opts.listIds?.length ? opts.listIds : defaultListId() ? [defaultListId()] : [];

  const attributes = {};
  if (opts.name) {
    attributes.FIRSTNAME = firstName(opts.name);
    attributes.LASTNAME = opts.name.split(/\s+/).slice(1).join(' ') || undefined;
  }
  if (opts.phone) attributes.SMS = opts.phone;
  if (opts.company) attributes.COMPANY = opts.company;
  if (opts.country) attributes.COUNTRY = opts.country;
  if (opts.source) attributes.LEAD_SOURCE = opts.source;
  if (opts.leadId) attributes.CRM_LEAD_ID = opts.leadId;

  const payload = {
    email: opts.email.trim().toLowerCase(),
    attributes,
    updateEnabled: true,
  };
  if (listIds.length) payload.listIds = listIds;

  return brevoFetch('/contacts', { method: 'POST', body: JSON.stringify(payload) });
}

/** @returns {Promise<{ lists: Array<{ id: number, name: string, totalSubscribers?: number }> }>} */
export async function getContactLists() {
  const data = await brevoFetch('/contacts/lists?limit=50&offset=0');
  const lists = (data.lists || []).map((l) => ({
    id: l.id,
    name: l.name,
    totalSubscribers: l.totalSubscribers ?? l.totalBlacklisted,
  }));
  return { lists, defaultListId: defaultListId() };
}

export function getBrevoPublicConfig() {
  const mailboxUser =
    (process.env.SENDER_MAILBOX_USER || process.env.BREVO_SENDER_EMAIL || '').trim() || null;
  const mailboxPass = Boolean((process.env.SENDER_MAILBOX_PASS || '').trim());
  const mailboxSyncRequested = ['1', 'true', 'yes', 'on'].includes(
    String(process.env.SENDER_MAILBOX_SYNC || '').trim().toLowerCase(),
  );
  return {
    enabled: brevoEnabled(),
    sender: process.env.BREVO_SENDER_EMAIL || null,
    senderName: process.env.BREVO_SENDER_NAME || null,
    defaultListId: defaultListId(),
    replyDomain: replyDomain(),
    inboundRepliesEnabled: Boolean(replyDomain()),
    senderMailboxSyncEnabled: mailboxSyncRequested && Boolean(mailboxUser && mailboxPass),
    senderMailboxUser: mailboxUser,
  };
}
