import { Router } from 'express';
import { v4 as uuid } from 'uuid';
import { authRequired, requirePermission, requireAnyPermission } from '../middleware/auth.js';
import { db } from '../db.js';
import {
  applyMergeTags,
  brevoEnabled,
  getBrevoPublicConfig,
  getContactLists,
  getTemplateById,
  getTemplatesForSource,
  COLD_EMAIL_TEMPLATES,
  VALID_MERGE_TAGS,
  sendTransactionalEmail,
  upsertContact,
} from '../lib/brevo.js';
import { processDueScheduledEmails } from '../lib/scheduledEmailWorker.js';
import {
  backfillLegacyEmailAccountIds,
  createEmailAccount,
  emailAccountMatch,
  getAccountSendQuota,
  getEmailAccount,
  listEmailAccounts,
  resolveSendAccount,
  updateEmailAccount,
} from '../lib/emailAccounts.js';
import {
  getEmailSuppression,
  getSuppressedEmailSet,
  listSuppressions,
  reasonStopMessage,
  suppressEmail,
  unsuppressEmail,
} from '../lib/emailSuppression.js';
import {
  createEmailTemplate,
  deleteEmailTemplate,
  listEmailTemplates,
  updateEmailTemplate,
} from '../lib/emailTemplates.js';
import * as campaigns from '../lib/campaigns.js';
import { canAccessLead, canUpdateLead, leadVisibilityClause, roleHasPermission } from '../lib/permissions.js';
import { excludeTestAndPakistanSql } from '../lib/leadFilters.js';
import { inferRecipientFromEmail } from '../lib/emailGreeting.js';
import { claimLeadIfUnassigned } from '../lib/leadAutomation.js';
import {
  getEmailReply,
  getEmailReplyInboxCounts,
  getLeadConversation,
  getLeadEmailHistory,
  ingestBrevoInboundEmail,
  ingestBrevoWebhookEvent,
  listEmailReplies,
  markEmailReplyRead,
  markWarmupEmailRepliesRead,
  recordEmailSend,
  sendCrmReplyToInbound,
  setEmailReplyInboxKind,
} from '../lib/emailLog.js';
import { resolveAnalyticsBounds } from '../lib/periodBounds.js';

const router = Router();

/** Normalize ISO timestamps for SQLite datetime() comparisons. */
const DT = (col) => `datetime(REPLACE(REPLACE(${col}, 'T', ' '), 'Z', ''))`;
/** Calendar day in Asia/Karachi (UTC+5, no DST) for daily rollups. */
const DAY_KARACHI = (col) => `date(datetime(REPLACE(REPLACE(${col}, 'T', ' '), 'Z', ''), '+5 hours'))`;

function resolveEmailContent({
  subject,
  htmlContent,
  textContent,
  templateId,
  lead,
  user,
  emailAccountId = null,
}) {
  const { sender } = resolveSendAccount(emailAccountId);
  // Prefer From-account display name so {{sender_name}} matches the selected sender
  // (same order as scheduledEmailWorker / campaign sends).
  const mergeSender = {
    name: sender.name || user?.name,
    email: sender.email,
  };
  if (templateId) {
    const tpl = getTemplateById(templateId);
    if (!tpl) throw Object.assign(new Error('Unknown template'), { status: 400 });
    return {
      subject: applyMergeTags(subject || tpl.subject, lead, mergeSender),
      htmlContent: applyMergeTags(htmlContent || tpl.htmlContent, lead, mergeSender),
      textContent: applyMergeTags(textContent || tpl.textContent, lead, mergeSender),
      sender,
    };
  }
  return {
    subject: applyMergeTags(subject, lead, mergeSender),
    htmlContent: htmlContent ? applyMergeTags(htmlContent, lead, mergeSender) : undefined,
    textContent: textContent ? applyMergeTags(textContent, lead, mergeSender) : undefined,
    sender,
  };
}

function assertWebhookSecret(req, res) {
  const expected = (process.env.BREVO_WEBHOOK_SECRET || '').trim();
  if (!expected) return true; // allow when unset (dev); set in prod
  const provided =
    req.query.secret ||
    req.headers['x-brevo-secret'] ||
    req.headers['x-webhook-secret'] ||
    '';
  if (String(provided) !== expected) {
    res.status(401).json({ error: 'Invalid webhook secret' });
    return false;
  }
  return true;
}

/** Brevo transactional webhook — open / click / delivered / reply / bounce */
router.post('/webhooks/brevo', (req, res) => {
  if (!assertWebhookSecret(req, res)) return;

  const body = req.body;
  const events = Array.isArray(body) ? body : body ? [body] : [];
  const results = [];
  for (const evt of events) {
    try {
      results.push(ingestBrevoWebhookEvent(evt));
    } catch (err) {
      results.push({ ok: false, skipped: err.message || 'error' });
    }
  }
  res.json({ ok: true, processed: results.length, results: results.slice(0, 50) });
});

/**
 * Brevo Inbound Parsing webhook — full reply bodies.
 * Configure in Brevo: type=inbound, events=[inboundEmailProcessed], domain=BREVO_REPLY_DOMAIN
 * URL: https://crm-api.bmgenie.ai/api/email/webhooks/brevo-inbound?secret=...
 */
router.post('/webhooks/brevo-inbound', (req, res) => {
  if (!assertWebhookSecret(req, res)) return;

  const body = req.body || {};
  const items = Array.isArray(body.items)
    ? body.items
    : Array.isArray(body)
      ? body
      : body.MessageId || body.From
        ? [body]
        : [];

  const results = [];
  for (const item of items) {
    try {
      results.push(ingestBrevoInboundEmail(item));
    } catch (err) {
      results.push({ ok: false, skipped: err.message || 'error' });
    }
  }
  res.json({ ok: true, processed: results.length, results: results.slice(0, 50) });
});

router.get('/status', authRequired, async (_req, res) => {
  let mailbox = null;
  try {
    const { senderMailboxSyncConfig } = await import('../lib/senderMailboxSync.js');
    mailbox = senderMailboxSyncConfig();
  } catch {
    mailbox = null;
  }
  res.json({
    ...getBrevoPublicConfig(),
    webhookPath: '/api/email/webhooks/brevo',
    inboundWebhookPath: '/api/email/webhooks/brevo-inbound',
    webhookSecretConfigured: Boolean((process.env.BREVO_WEBHOOK_SECRET || '').trim()),
    senderMailbox: mailbox
      ? {
          enabled: mailbox.enabled,
          configured: mailbox.configured,
          user: mailbox.user,
          host: mailbox.host,
          lastSyncAt: mailbox.lastSyncAt,
          lastIngested: mailbox.lastIngested,
          lastError: mailbox.lastError,
        }
      : null,
  });
});

/** Manually poll magic.retouching IMAP for replies that landed on From (CEO/manager). */
router.post(
  '/mailbox-sync',
  authRequired,
  requireAnyPermission('analytics:view_all', 'leads:view_all'),
  async (_req, res) => {
    try {
      const { syncSenderMailboxOnce, senderMailboxSyncConfig } = await import(
        '../lib/senderMailboxSync.js'
      );
      const cfg = senderMailboxSyncConfig();
      if (!cfg.enabled) {
        return res.status(400).json({
          error:
            'Sender mailbox sync is off. Set SENDER_MAILBOX_SYNC=true and SENDER_MAILBOX_USER / SENDER_MAILBOX_PASS on the API server.',
        });
      }
      const result = await syncSenderMailboxOnce();
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err.message || 'Mailbox sync failed' });
    }
  },
);

/** Email replies inbox for BD / telesales */
router.get(
  '/replies',
  authRequired,
  requireAnyPermission('leads:view_all', 'leads:view_own'),
  (req, res) => {
    const canViewAll = roleHasPermission(req.user.role, 'leads:view_all');
    const unreadOnly =
      req.query.unread === '1' ||
      req.query.unread === 'true' ||
      req.query.status === 'unread';
    const bucket = String(req.query.bucket || req.query.kind || 'campaign').toLowerCase();
    const rows = listEmailReplies({
      user: req.user,
      q: String(req.query.q || '').trim(),
      unreadOnly,
      bucket: ['campaign', 'warmup', 'all'].includes(bucket) ? bucket : 'campaign',
      limit: Number(req.query.limit) || 100,
      canViewAll,
    });
    res.json(rows);
  },
);

router.get(
  '/replies/counts',
  authRequired,
  requireAnyPermission('leads:view_all', 'leads:view_own'),
  (req, res) => {
    const canViewAll = roleHasPermission(req.user.role, 'leads:view_all');
    res.json(getEmailReplyInboxCounts({ user: req.user, canViewAll }));
  },
);

/** Mark Instantly warm-up / non-campaign inbox noise as read in bulk. */
router.post(
  '/replies/mark-warmup-read',
  authRequired,
  requireAnyPermission('leads:view_all', 'leads:view_own'),
  (req, res) => {
    try {
      const canViewAll = roleHasPermission(req.user.role, 'leads:view_all');
      res.json(markWarmupEmailRepliesRead({ user: req.user, canViewAll }));
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  },
);

router.get(
  '/replies/:id',
  authRequired,
  requireAnyPermission('leads:view_all', 'leads:view_own'),
  (req, res) => {
    const row = getEmailReply(req.params.id);
    if (!row) return res.status(404).json({ error: 'Reply not found' });
    if (row.lead_id) {
      const lead = db.prepare(`SELECT * FROM leads WHERE id = ?`).get(row.lead_id);
      if (lead && !canAccessLead(req.user, lead)) {
        return res.status(403).json({ error: 'Permission denied' });
      }
    }
    res.json(row);
  },
);

router.post(
  '/replies/:id/read',
  authRequired,
  requireAnyPermission('leads:view_all', 'leads:view_own'),
  (req, res) => {
    const row = getEmailReply(req.params.id);
    if (!row) return res.status(404).json({ error: 'Reply not found' });
    if (row.lead_id) {
      const lead = db.prepare(`SELECT * FROM leads WHERE id = ?`).get(row.lead_id);
      if (lead && !canAccessLead(req.user, lead)) {
        return res.status(403).json({ error: 'Permission denied' });
      }
    }
    const read = req.body?.read !== false;
    res.json(markEmailReplyRead(req.params.id, read));
  },
);

/** Move a thread between Campaign replies and Warm-up section. */
router.post(
  '/replies/:id/inbox-kind',
  authRequired,
  requireAnyPermission('leads:view_all', 'leads:view_own'),
  (req, res) => {
    try {
      const row = getEmailReply(req.params.id);
      if (!row) return res.status(404).json({ error: 'Reply not found' });
      if (row.lead_id) {
        const lead = db.prepare(`SELECT * FROM leads WHERE id = ?`).get(row.lead_id);
        if (lead && !canAccessLead(req.user, lead)) {
          return res.status(403).json({ error: 'Permission denied' });
        }
      }
      const kind = req.body?.kind || req.body?.inboxKind || req.body?.bucket;
      res.json(setEmailReplyInboxKind(req.params.id, kind));
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  },
);

/** Reply to an inbound prospect message from CRM via Brevo mailbox (threaded). */
router.post(
  '/replies/:id/reply',
  authRequired,
  requireAnyPermission('leads:update_any', 'leads:update_own'),
  async (req, res) => {
    try {
      const row = getEmailReply(req.params.id);
      if (!row) return res.status(404).json({ error: 'Reply not found' });
      if (row.lead_id) {
        const lead = db.prepare(`SELECT * FROM leads WHERE id = ?`).get(row.lead_id);
        if (!lead) return res.status(404).json({ error: 'Lead not found' });
        if (!canUpdateLead(req.user, lead)) {
          return res.status(403).json({ error: 'Permission denied' });
        }
      }

      const message = req.body?.message || req.body?.text || req.body?.body || '';
      const result = await sendCrmReplyToInbound({
        replyId: req.params.id,
        user: req.user,
        bodyText: message,
        subject: req.body?.subject || null,
        sendTransactionalEmail,
      });
      res.json(result);
    } catch (err) {
      const status = err.code === 'BREVO_DISABLED' ? 503 : err.status || 500;
      res.status(status).json({ error: err.message || 'Failed to send reply' });
    }
  },
);

router.get('/templates', authRequired, (req, res) => {
  const templates = listEmailTemplates();
  res.json({ templates, validMergeTags: VALID_MERGE_TAGS });
});

router.post(
  '/templates',
  authRequired,
  requireAnyPermission('email:bulk_send', 'leads:update_any', 'leads:update_own'),
  (req, res) => {
    try {
      const result = createEmailTemplate(req.body || {}, { userId: req.user.id });
      res.status(201).json(result);
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  },
);

router.patch(
  '/templates/:id',
  authRequired,
  requireAnyPermission('email:bulk_send', 'leads:update_any', 'leads:update_own'),
  (req, res) => {
    try {
      const result = updateEmailTemplate(req.params.id, req.body || {}, { userId: req.user.id });
      res.json(result);
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  },
);

router.delete(
  '/templates/:id',
  authRequired,
  requireAnyPermission('email:bulk_send', 'leads:update_any', 'leads:update_own'),
  (req, res) => {
    try {
      res.json(deleteEmailTemplate(req.params.id));
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  },
);

/** Global suppression list (hard bounces, spam complaints, unsubscribes, manual). */
router.get(
  '/suppressions',
  authRequired,
  requireAnyPermission('email:bulk_send', 'email:manage_campaigns', 'leads:view_all'),
  (req, res) => {
    try {
      const data = listSuppressions({
        reason: req.query.reason || '',
        q: req.query.q || '',
        limit: req.query.limit,
        offset: req.query.offset,
      });
      res.json(data);
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  },
);

router.post(
  '/suppressions',
  authRequired,
  requireAnyPermission('email:bulk_send', 'email:manage_campaigns', 'leads:update_any'),
  (req, res) => {
    try {
      const { email, reason, notes, leadId } = req.body || {};
      const result = suppressEmail({
        email,
        reason: reason || 'manual',
        source: 'crm_manual',
        leadId: leadId || null,
        notes: notes || null,
        userId: req.user.id,
      });
      res.status(201).json(result);
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  },
);

router.delete(
  '/suppressions/:id',
  authRequired,
  requireAnyPermission('email:manage_campaigns', 'leads:update_any'),
  (req, res) => {
    try {
      res.json(unsuppressEmail(req.params.id));
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  },
);

router.get('/lists', authRequired, requireAnyPermission('email:bulk_send', 'leads:assign', 'leads:import'), async (_req, res) => {
  try {
    const data = await getContactLists();
    res.json(data);
  } catch (err) {
    const status = err.code === 'BREVO_DISABLED' ? 503 : err.status || 500;
    res.status(status).json({ error: err.message || 'Failed to load lists' });
  }
});

/** Sync one lead to Brevo contacts (+ default list). */
router.post(
  '/leads/:id/sync',
  authRequired,
  requireAnyPermission('leads:update_any', 'leads:update_own'),
  async (req, res) => {
    try {
      const lead = db.prepare(`SELECT * FROM leads WHERE id = ?`).get(req.params.id);
      if (!lead) return res.status(404).json({ error: 'Lead not found' });
      if (!canUpdateLead(req.user, lead)) {
        return res.status(403).json({ error: 'Permission denied' });
      }
      if (!lead.email) return res.status(400).json({ error: 'Lead has no email' });

      const listIds = Array.isArray(req.body?.listIds)
        ? req.body.listIds.map(Number).filter((n) => n > 0)
        : undefined;

      const result = await upsertContact({
        email: lead.email,
        name: lead.name,
        phone: lead.phone,
        company: lead.company,
        country: lead.country,
        leadId: lead.id,
        source: lead.source,
        listIds,
      });

      db.prepare(
        `INSERT INTO lead_activities (id, lead_id, user_id, type, summary)
         VALUES (?, ?, ?, 'brevo_sync', ?)`,
      ).run(uuid(), lead.id, req.user.id, `Synced to Brevo contacts`);

      res.json({ ok: true, brevo: result });
    } catch (err) {
      const status = err.code === 'BREVO_DISABLED' ? 503 : err.status || 500;
      res.status(status).json({ error: err.message || 'Sync failed' });
    }
  },
);

/** Bulk sync leads with email → Brevo list. */
router.post(
  '/sync-bulk',
  authRequired,
  requirePermission('email:bulk_send'),
  async (req, res) => {
    try {
      const { leadIds, listIds } = req.body || {};
      if (!Array.isArray(leadIds) || !leadIds.length) {
        return res.status(400).json({ error: 'leadIds[] required' });
      }
      const ids = leadIds.slice(0, 100);
      const placeholders = ids.map(() => '?').join(',');
      let leads = db
        .prepare(`SELECT * FROM leads WHERE id IN (${placeholders}) AND email IS NOT NULL AND email != ''`)
        .all(...ids);

      // BD: own leads + shared product pool (e.g. free credit)
      leads = leads.filter((lead) => canUpdateLead(req.user, lead));

      let synced = 0;
      let failed = 0;
      const errors = [];
      const parsedListIds = Array.isArray(listIds)
        ? listIds.map(Number).filter((n) => n > 0)
        : undefined;

      for (const lead of leads) {
        try {
          await upsertContact({
            email: lead.email,
            name: lead.name,
            phone: lead.phone,
            company: lead.company,
            country: lead.country,
            leadId: lead.id,
            source: lead.source,
            listIds: parsedListIds,
          });
          db.prepare(
            `INSERT INTO lead_activities (id, lead_id, user_id, type, summary)
             VALUES (?, ?, ?, 'brevo_sync', ?)`,
          ).run(uuid(), lead.id, req.user.id, 'Synced to Brevo (bulk)');
          synced += 1;
        } catch (e) {
          failed += 1;
          errors.push({ leadId: lead.id, email: lead.email, error: e.message });
        }
      }

      res.json({ synced, failed, errors: errors.slice(0, 10) });
    } catch (err) {
      const status = err.code === 'BREVO_DISABLED' ? 503 : err.status || 500;
      res.status(status).json({ error: err.message || 'Bulk sync failed' });
    }
  },
);

/** Send cold email to one lead via Brevo transactional API. */
router.post(
  '/leads/:id/send',
  authRequired,
  requireAnyPermission('leads:update_any', 'leads:update_own'),
  async (req, res) => {
    try {
      const lead = db.prepare(`SELECT * FROM leads WHERE id = ?`).get(req.params.id);
      if (!lead) return res.status(404).json({ error: 'Lead not found' });
      if (!canUpdateLead(req.user, lead)) {
        return res.status(403).json({ error: 'Permission denied' });
      }
      if (!lead.email) return res.status(400).json({ error: 'Lead has no email' });

      const supp = getEmailSuppression(lead.email);
      if (supp) {
        return res.status(400).json({
          error: `Blocked: ${reasonStopMessage(supp.reason)} (${lead.email})`,
          suppressed: true,
          reason: supp.reason,
        });
      }

      const { subject, htmlContent, textContent, templateId, syncToBrevo, emailAccountId } =
        req.body || {};
      const { accountId } = resolveSendAccount(emailAccountId || null);
      const quota = getAccountSendQuota(accountId);
      if (quota.capReached) {
        return res.status(429).json({
          error: `Daily send limit reached for this inbox (${quota.sentToday}/${quota.dailyLimit}). Try another inbox or wait until tomorrow.`,
          capReached: true,
        });
      }
      const content = resolveEmailContent({
        subject,
        htmlContent,
        textContent,
        templateId,
        lead,
        user: req.user,
        emailAccountId: accountId,
      });

      if (!content.subject || (!content.htmlContent && !content.textContent)) {
        return res.status(400).json({
          error: 'subject and htmlContent or textContent required (or use templateId)',
        });
      }

      if (syncToBrevo !== false) {
        await upsertContact({
          email: lead.email,
          name: lead.name,
          phone: lead.phone,
          company: lead.company,
          country: lead.country,
          leadId: lead.id,
          source: lead.source,
        }).catch(() => {});
      }

      const result = await sendTransactionalEmail({
        toEmail: lead.email,
        toName: lead.name || undefined,
        subject: content.subject,
        htmlContent: content.htmlContent,
        textContent: content.textContent,
        leadId: lead.id,
        sender: content.sender,
      });

      recordEmailSend({
        leadId: lead.id,
        userId: req.user.id,
        subject: content.subject,
        toEmail: lead.email,
        templateId: templateId || null,
        brevoMessageId: result?.messageId || result?.message_id || null,
        source: 'transactional',
        summaryPrefix: 'Brevo cold email',
        htmlContent: content.htmlContent || null,
        textContent: content.textContent || null,
        emailAccountId: accountId,
      });

      // BD working a shared product-pool lead (e.g. free credit) becomes the owner
      claimLeadIfUnassigned(lead.id, req.user.id);

      // Outreach stays on qualified — funnel stage only advances on reply/demo/trial/paid
      res.json({ ok: true, brevo: result, subject: content.subject });
    } catch (err) {
      const status = err.status || (err.code === 'BREVO_DISABLED' ? 503 : 500);
      res.status(status).json({ error: err.message || 'Send failed' });
    }
  },
);

const DIRECT_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function cleanEmailAddress(raw) {
  return String(raw || '').trim().toLowerCase();
}

function buildDirectMergeLead({ targetEmail, explicitName, userRole }) {
  const inferred = inferRecipientFromEmail(targetEmail);
  return {
    inferred,
    mergeLead: {
      name: explicitName || inferred.firstName,
      email: targetEmail,
      company: null,
      country: null,
      source: userRole === 'telesales' ? 'telesales' : 'manual',
    },
  };
}

/** Search accessible CRM leads with email for the Cold Email "To" picker (includes SDR-worked leads for BD). */
router.get(
  '/recipients',
  authRequired,
  requireAnyPermission('email:bulk_send', 'leads:update_any', 'leads:update_own'),
  (req, res) => {
    const q = String(req.query.q || '').trim();
    const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 50);

    const clauses = [
      `l.email IS NOT NULL AND trim(l.email) != ''`,
      `(l.archived_at IS NULL OR l.archived_at = '')`,
      excludeTestAndPakistanSql('l'),
    ];
    const params = [];

    if (!roleHasPermission(req.user.role, 'leads:view_all')) {
      const visibility = leadVisibilityClause(req.user, { columnPrefix: 'l' });
      if (req.user.role === 'telesales') {
        clauses.push(
          `(${visibility.sql}
            OR l.source = 'cold_call'
            OR EXISTS (SELECT 1 FROM users cu WHERE cu.id = l.created_by AND cu.role = 'caller')
            OR EXISTS (
              SELECT 1 FROM lead_activities la
              JOIN users au ON au.id = la.user_id
              WHERE la.lead_id = l.id AND au.role = 'caller'
            ))`,
        );
        params.push(...visibility.params);
      } else {
        clauses.push(visibility.sql);
        params.push(...visibility.params);
      }
    }

    if (q) {
      const like = `%${q.toLowerCase()}%`;
      clauses.push(
        `(lower(COALESCE(l.name, '')) LIKE ? OR lower(COALESCE(l.email, '')) LIKE ? OR lower(COALESCE(l.company, '')) LIKE ?)`,
      );
      params.push(like, like, like);
    }

    const rows = db
      .prepare(
        `SELECT l.id, l.name, l.email, l.company, l.source, l.status, l.last_emailed_at
         FROM leads l
         WHERE ${clauses.join(' AND ')}
         ORDER BY
           CASE WHEN lower(COALESCE(l.email, '')) = ? THEN 0 ELSE 1 END,
           l.updated_at DESC
         LIMIT ?`,
      )
      .all(...params, q.toLowerCase(), limit);

    res.json({ recipients: rows });
  },
);

/** Send an individual cold email directly from Compose (manual email address or existing CRM lead). */
router.post(
  '/send-direct',
  authRequired,
  requireAnyPermission('email:bulk_send', 'leads:update_any', 'leads:update_own'),
  async (req, res) => {
    try {
      const {
        toEmail,
        toName,
        leadId,
        subject,
        htmlContent,
        textContent,
        templateId,
        syncToBrevo,
        emailAccountId,
      } = req.body || {};

      let lead = null;
      let targetEmail = '';

      if (leadId) {
        lead = db.prepare(`SELECT * FROM leads WHERE id = ?`).get(leadId);
        if (!lead) return res.status(404).json({ error: 'Lead not found' });
        if (!canUpdateLead(req.user, lead)) {
          return res.status(403).json({ error: 'Permission denied' });
        }
        targetEmail = cleanEmailAddress(toEmail) || cleanEmailAddress(lead.email);
        if (!targetEmail || !DIRECT_EMAIL_RE.test(targetEmail)) {
          return res.status(400).json({ error: 'Valid recipient email address is required' });
        }
      } else {
        targetEmail = cleanEmailAddress(toEmail);
        if (!targetEmail || !DIRECT_EMAIL_RE.test(targetEmail)) {
          return res.status(400).json({ error: 'Enter a valid recipient email address' });
        }
        lead =
          db
            .prepare(`SELECT * FROM leads WHERE lower(trim(email)) = ? ORDER BY updated_at DESC LIMIT 1`)
            .get(targetEmail) || null;
      }

      const supp = getEmailSuppression(targetEmail);
      if (supp) {
        return res.status(400).json({
          error: `Blocked: ${reasonStopMessage(supp.reason)} (${targetEmail})`,
          suppressed: true,
          reason: supp.reason,
        });
      }

      const { accountId } = resolveSendAccount(emailAccountId || null);
      const quota = getAccountSendQuota(accountId);
      if (quota.capReached) {
        return res.status(429).json({
          error: `Daily send limit reached for this inbox (${quota.sentToday}/${quota.dailyLimit}). Try another inbox or wait until tomorrow.`,
          capReached: true,
        });
      }

      const explicitName = toName ? String(toName).trim() : '';
      const { inferred, mergeLead: directFallbackLead } = buildDirectMergeLead({
        targetEmail,
        explicitName,
        userRole: req.user.role,
      });
      const mergeLead = lead || directFallbackLead;

      const content = resolveEmailContent({
        subject,
        htmlContent,
        textContent,
        templateId,
        lead: mergeLead,
        user: req.user,
        emailAccountId: accountId,
      });

      if (!content.subject || (!content.htmlContent && !content.textContent)) {
        return res.status(400).json({
          error: 'subject and htmlContent or textContent required (or use templateId)',
        });
      }

      let leadCreated = false;
      if (!lead) {
        const newLeadId = uuid();
        const nowIso = new Date().toISOString();
        const leadSource = req.user.role === 'telesales' ? 'telesales' : 'manual';
        const leadName =
          explicitName || (inferred.kind === 'unknown' ? targetEmail : inferred.firstName);
        db.prepare(
          `INSERT INTO leads (
             id, name, email, source, status, created_by, assigned_to, assigned_at, assigned_by, date_added
           ) VALUES (?, ?, ?, ?, 'uncontacted', ?, ?, ?, ?, ?)`,
        ).run(
          newLeadId,
          leadName,
          targetEmail,
          leadSource,
          req.user.id,
          req.user.id,
          nowIso,
          req.user.id,
          nowIso,
        );
        lead = db.prepare(`SELECT * FROM leads WHERE id = ?`).get(newLeadId);
        leadCreated = true;
      }

      if (syncToBrevo !== false) {
        await upsertContact({
          email: targetEmail,
          name: explicitName || lead.name,
          phone: lead.phone,
          company: lead.company,
          country: lead.country,
          leadId: lead.id,
          source: lead.source,
        }).catch(() => {});
      }

      const result = await sendTransactionalEmail({
        toEmail: targetEmail,
        toName: explicitName || lead.name || undefined,
        subject: content.subject,
        htmlContent: content.htmlContent,
        textContent: content.textContent,
        leadId: lead.id,
        sender: content.sender,
      });

      recordEmailSend({
        leadId: lead.id,
        userId: req.user.id,
        subject: content.subject,
        toEmail: targetEmail,
        templateId: templateId || null,
        brevoMessageId: result?.messageId || result?.message_id || null,
        source: 'transactional',
        summaryPrefix: 'Brevo cold email',
        htmlContent: content.htmlContent || null,
        textContent: content.textContent || null,
        emailAccountId: accountId,
      });

      if (canUpdateLead(req.user, lead)) {
        claimLeadIfUnassigned(lead.id, req.user.id);
      }

      res.json({
        ok: true,
        brevo: result,
        subject: content.subject,
        toEmail: targetEmail,
        leadId: lead.id,
        leadName: lead.name,
        leadCreated,
      });
    } catch (err) {
      const status = err.status || (err.code === 'BREVO_DISABLED' ? 503 : 500);
      res.status(status).json({ error: err.message || 'Send failed' });
    }
  },
);

/** Bulk cold email — max 25 per request. Telesales limited to accessible leads. */
router.post(
  '/bulk-send',
  authRequired,
  requirePermission('email:bulk_send'),
  async (req, res) => {
    try {
      const {
        leadIds,
        subject,
        htmlContent,
        textContent,
        templateId,
        syncToBrevo,
        emailAccountId,
      } = req.body || {};
      if (!Array.isArray(leadIds) || !leadIds.length) {
        return res.status(400).json({ error: 'leadIds[] required' });
      }

      const { accountId } = resolveSendAccount(emailAccountId || null);
      const quota = getAccountSendQuota(accountId);
      if (quota.capReached) {
        return res.status(429).json({
          error: `Daily send limit reached for this inbox (${quota.sentToday}/${quota.dailyLimit}).`,
          capReached: true,
        });
      }

      const ids = leadIds.slice(0, 25);
      const placeholders = ids.map(() => '?').join(',');
      let leads = db
        .prepare(`SELECT * FROM leads WHERE id IN (${placeholders}) AND email IS NOT NULL AND email != ''`)
        .all(...ids);

      leads = leads.filter((lead) => canUpdateLead(req.user, lead));

      // Exclude globally suppressed emails
      const suppressedSet = getSuppressedEmailSet(leads.map((l) => l.email));
      const beforeSupp = leads.length;
      leads = leads.filter((l) => !suppressedSet.has(String(l.email || '').trim().toLowerCase()));
      const skippedSuppressed = beforeSupp - leads.length;

      if (!leads.length) {
        return res.status(400).json({
          error:
            skippedSuppressed > 0
              ? `All ${skippedSuppressed} selected lead(s) are suppressed (hard bounce, spam, or unsubscribed)`
              : 'No accessible leads with email addresses found',
          skippedSuppressed,
        });
      }

      // Cap batch to remaining daily quota for this inbox
      let skippedDailyCap = 0;
      if (leads.length > quota.remaining) {
        skippedDailyCap = leads.length - quota.remaining;
        leads = leads.slice(0, quota.remaining);
      }

      let sent = 0;
      let failed = 0;
      const errors = [];

      for (const lead of leads) {
        try {
          const content = resolveEmailContent({
            subject,
            htmlContent,
            textContent,
            templateId,
            lead,
            user: req.user,
            emailAccountId: accountId,
          });
          if (!content.subject || (!content.htmlContent && !content.textContent)) {
            throw new Error('Missing subject or body');
          }

          if (syncToBrevo !== false) {
            await upsertContact({
              email: lead.email,
              name: lead.name,
              phone: lead.phone,
              company: lead.company,
              country: lead.country,
              leadId: lead.id,
              source: lead.source,
            }).catch(() => {});
          }

          await sendTransactionalEmail({
            toEmail: lead.email,
            toName: lead.name || undefined,
            subject: content.subject,
            htmlContent: content.htmlContent,
            textContent: content.textContent,
            leadId: lead.id,
            sender: content.sender,
          }).then((result) => {
            recordEmailSend({
              leadId: lead.id,
              userId: req.user.id,
              subject: content.subject,
              toEmail: lead.email,
              templateId: templateId || null,
              brevoMessageId: result?.messageId || result?.message_id || null,
              source: 'bulk',
              summaryPrefix: 'Brevo bulk',
              htmlContent: content.htmlContent || null,
              textContent: content.textContent || null,
              emailAccountId: accountId,
            });
            claimLeadIfUnassigned(lead.id, req.user.id);
          });

          sent += 1;
          await new Promise((r) => setTimeout(r, 200));
        } catch (e) {
          failed += 1;
          errors.push({ leadId: lead.id, email: lead.email, error: e.message });
        }
      }

      res.json({
        sent,
        failed,
        skippedSuppressed,
        skippedDailyCap,
        errors: errors.slice(0, 10),
      });
    } catch (err) {
      const status = err.code === 'BREVO_DISABLED' ? 503 : err.status || 500;
      res.status(status).json({ error: err.message || 'Bulk send failed' });
    }
  },
);

/** Preview merged template for a lead (no send). Supports sample lead for campaign drafts. */
router.post(
  '/preview',
  authRequired,
  requireAnyPermission(
    'leads:update_any',
    'leads:update_own',
    'email:bulk_send',
    'email:manage_campaigns',
  ),
  (req, res) => {
    const {
      leadId,
      toEmail,
      toName,
      templateId,
      subject,
      htmlContent,
      textContent,
      sample,
      sampleLead,
      sampleName,
      sampleCompany,
      emailAccountId,
    } = req.body || {};

    let lead = null;
    let previewMode = 'lead';
    const cleanTo = cleanEmailAddress(toEmail);

    if (leadId) {
      lead = db.prepare(`SELECT * FROM leads WHERE id = ?`).get(leadId);
      if (!lead) return res.status(404).json({ error: 'Lead not found' });
      if (!canUpdateLead(req.user, lead) && !roleHasPermission(req.user.role, 'email:manage_campaigns')) {
        return res.status(403).json({ error: 'Permission denied' });
      }
    } else if (cleanTo) {
      const existing =
        db
          .prepare(`SELECT * FROM leads WHERE lower(trim(email)) = ? ORDER BY updated_at DESC LIMIT 1`)
          .get(cleanTo) || null;
      if (existing) {
        lead = existing;
        previewMode = 'lead';
      } else {
        const explicitName = toName ? String(toName).trim() : '';
        lead = buildDirectMergeLead({
          targetEmail: cleanTo,
          explicitName,
          userRole: req.user.role,
        }).mergeLead;
        previewMode = 'direct';
      }
    } else if (sample || sampleLead || !leadId) {
      lead = {
        name: String(sampleName || 'Alex Rivera').trim() || 'Alex Rivera',
        company: String(sampleCompany || 'Horizon Realty').trim() || 'Horizon Realty',
        email: 'alex.rivera@example.com',
        country: 'US',
        source: 'telesales',
      };
      previewMode = 'sample';
    }

    try {
      const content = resolveEmailContent({
        subject,
        htmlContent,
        textContent,
        templateId,
        lead,
        user: req.user,
        emailAccountId: emailAccountId || null,
      });
      res.json({
        ...content,
        previewMode,
        sampleLead: previewMode === 'sample'
          ? { name: lead.name, company: lead.company, email: lead.email }
          : undefined,
      });
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message });
    }
  },
);

/** Schedule bulk cold email for later (worker sends when due). Max 25 leads. */
router.post(
  '/schedule',
  authRequired,
  requirePermission('email:bulk_send'),
  (req, res) => {
    const {
      leadIds,
      subject,
      htmlContent,
      textContent,
      templateId,
      syncToBrevo,
      scheduledAt,
      emailAccountId,
    } = req.body || {};

    if (!Array.isArray(leadIds) || !leadIds.length) {
      return res.status(400).json({ error: 'leadIds[] required' });
    }
    if (!scheduledAt) {
      return res.status(400).json({ error: 'scheduledAt required (ISO datetime)' });
    }

    const when = new Date(scheduledAt);
    if (Number.isNaN(when.getTime())) {
      return res.status(400).json({ error: 'Invalid scheduledAt' });
    }
    if (when.getTime() < Date.now() - 60_000) {
      return res.status(400).json({ error: 'scheduledAt must be in the future' });
    }

    if (!templateId && !subject) {
      return res.status(400).json({ error: 'subject or templateId required' });
    }
    if (!templateId && !htmlContent && !textContent) {
      return res.status(400).json({ error: 'htmlContent or textContent required (or use templateId)' });
    }

    const { accountId } = resolveSendAccount(emailAccountId || null);

    const ids = leadIds.slice(0, 25);
    const placeholders = ids.map(() => '?').join(',');
    let leads = db
      .prepare(
        `SELECT * FROM leads WHERE id IN (${placeholders}) AND email IS NOT NULL AND email != ''`,
      )
      .all(...ids)
      .filter((lead) => canUpdateLead(req.user, lead));

    const suppressedSet = getSuppressedEmailSet(leads.map((l) => l.email));
    const beforeSupp = leads.length;
    leads = leads.filter((l) => !suppressedSet.has(String(l.email || '').trim().toLowerCase()));
    const skippedSuppressed = beforeSupp - leads.length;

    if (!leads.length) {
      return res.status(400).json({
        error:
          skippedSuppressed > 0
            ? `All ${skippedSuppressed} selected lead(s) are suppressed (hard bounce, spam, or unsubscribed)`
            : 'No accessible leads with email addresses found',
        skippedSuppressed,
      });
    }

    const batchId = uuid();
    const scheduledSql = when.toISOString().slice(0, 19).replace('T', ' ');
    const insert = db.prepare(
      `INSERT INTO scheduled_emails (
         id, batch_id, lead_id, user_id, subject, html_content, text_content,
         template_id, sync_to_brevo, scheduled_at, status, email_account_id
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
    );

    const tx = db.transaction(() => {
      for (const lead of leads) {
        insert.run(
          uuid(),
          batchId,
          lead.id,
          req.user.id,
          subject || null,
          htmlContent || null,
          textContent || null,
          templateId || null,
          syncToBrevo === false ? 0 : 1,
          scheduledSql,
          accountId,
        );
      }
    });
    tx();

    res.status(201).json({
      ok: true,
      batchId,
      scheduledAt: scheduledSql,
      count: leads.length,
      skippedSuppressed,
    });
  },
);

function parseScheduledUtc(raw) {
  if (!raw) return null;
  const s = String(raw).trim();
  if (!s) return null;
  const normalized = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(s)
    ? s
    : s.includes('T')
      ? `${s}Z`
      : `${s.replace(' ', 'T')}Z`;
  const d = new Date(normalized);
  return Number.isNaN(d.getTime()) ? null : d;
}

function getLocalDateKey(raw, timeZone) {
  const d = parseScheduledUtc(raw);
  if (!d) return String(raw || '').slice(0, 10);
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timeZone || 'Asia/Karachi',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(d);
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

/** List scheduled emails (own for telesales; team/all for manager/ceo). */
router.get(
  '/scheduled',
  authRequired,
  requirePermission('email:bulk_send'),
  (req, res) => {
    const canSeeAll = roleHasPermission(req.user.role, 'leads:view_all');
    const status = String(req.query.status || 'pending').toLowerCase();
    // High enough for campaign follow-ups; counts must not silently truncate.
    const limit = Math.min(Math.max(Number(req.query.limit) || 10000, 1), 20000);

    const selectSql = `SELECT s.*,
              l.name AS lead_name, l.email AS lead_email, u.name AS scheduled_by_name,
              c.name AS campaign_name, c.id AS campaign_id_join,
              c.timezone AS campaign_timezone,
              cs.step_order, cs.delay_days,
              ea.email AS sender_email, ea.label AS sender_label
       FROM scheduled_emails s
       LEFT JOIN leads l ON l.id = s.lead_id
       LEFT JOIN users u ON u.id = s.user_id
       LEFT JOIN email_campaigns c ON c.id = s.campaign_id
       LEFT JOIN email_campaign_steps cs ON cs.id = s.campaign_step_id
       LEFT JOIN email_accounts ea ON ea.id = s.email_account_id`;

    let rows;
    if (canSeeAll) {
      rows =
        status === 'all'
          ? db
              .prepare(`${selectSql} ORDER BY s.scheduled_at DESC LIMIT ?`)
              .all(limit)
          : db
              .prepare(`${selectSql} WHERE s.status = ? ORDER BY s.scheduled_at ASC LIMIT ?`)
              .all(status, limit);
    } else {
      rows =
        status === 'all'
          ? db
              .prepare(`${selectSql} WHERE s.user_id = ? ORDER BY s.scheduled_at DESC LIMIT ?`)
              .all(req.user.id, limit)
          : db
              .prepare(
                `${selectSql} WHERE s.user_id = ? AND s.status = ? ORDER BY s.scheduled_at ASC LIMIT ?`,
              )
              .all(req.user.id, status, limit);
    }

    // Campaign rows: one group per campaign + step + local date in campaign timezone
    // (collapses per-sender staggered minute slots into a single clean row).
    // Cold-email rows: keep batch_id grouping.
    const batches = new Map();
    for (const r of rows) {
      const groupKey = r.campaign_id
        ? `campaign:${r.campaign_id}:step:${r.campaign_step_id || 'x'}:${getLocalDateKey(r.scheduled_at, r.campaign_timezone)}`
        : `batch:${r.batch_id}`;
      if (!batches.has(groupKey)) {
        const stepOrder = Number(r.step_order) || null;
        batches.set(groupKey, {
          id: groupKey,
          batchId: r.batch_id,
          scheduledAt: r.scheduled_at,
          scheduledEndAt: r.scheduled_at,
          _minMs: parseScheduledUtc(r.scheduled_at)?.getTime() ?? null,
          _maxMs: parseScheduledUtc(r.scheduled_at)?.getTime() ?? null,
          _variants: new Set(),
          _senders: new Set(),
          status: r.status,
          subject: r.subject,
          templateId: r.template_id,
          scheduledByName: r.scheduled_by_name,
          campaignId: r.campaign_id || null,
          campaignName: r.campaign_name || null,
          timezone: r.campaign_timezone || null,
          stepOrder,
          emailType:
            r.campaign_id && stepOrder
              ? stepOrder <= 1
                ? 'new'
                : 'follow-up'
              : r.campaign_id
                ? 'campaign'
                : 'cold',
          stepLabel: stepOrder ? `Email ${stepOrder}` : null,
          variantKey: r.variant_key || null,
          count: 0,
          sent: 0,
          failed: 0,
          pending: 0,
          cancelled: 0,
          recipients: [],
        });
      }
      const b = batches.get(groupKey);
      const rowMs = parseScheduledUtc(r.scheduled_at)?.getTime() ?? null;
      if (rowMs !== null) {
        if (b._minMs === null || rowMs < b._minMs) {
          b._minMs = rowMs;
          b.scheduledAt = r.scheduled_at;
        }
        if (b._maxMs === null || rowMs > b._maxMs) {
          b._maxMs = rowMs;
          b.scheduledEndAt = r.scheduled_at;
        }
      }
      if (r.variant_key) b._variants.add(r.variant_key);
      if (r.sender_email) b._senders.add(r.sender_email);
      b.count += 1;
      if (r.status === 'sent') b.sent += 1;
      else if (r.status === 'failed') b.failed += 1;
      else if (r.status === 'cancelled') b.cancelled += 1;
      else b.pending += 1;
      if (r.status === 'pending') b.status = 'pending';
      b.recipients.push({
        id: r.id,
        leadId: r.lead_id,
        leadName: r.lead_name,
        leadEmail: r.lead_email,
        scheduledAt: r.scheduled_at,
        senderEmail: r.sender_email || null,
        senderLabel: r.sender_label || null,
        status: r.status,
        error: r.error,
        variantKey: r.variant_key || null,
      });
    }

    const result = [...batches.values()].map((b) => {
      const variants = [...b._variants].sort();
      const senders = [...b._senders];
      const { _minMs, _maxMs, _variants, _senders, ...clean } = b;
      return {
        ...clean,
        variantKey: variants.length ? variants.join(', ') : clean.variantKey,
        senderCount: senders.length,
        senders,
      };
    });

    res.json({ batches: result });
  },
);

/** Cancel specific pending scheduled rows (preferred for campaign step groups). */
router.post(
  '/scheduled/cancel',
  authRequired,
  requirePermission('email:bulk_send'),
  (req, res) => {
    const canSeeAll = roleHasPermission(req.user.role, 'leads:view_all');
    const ids = [...new Set((req.body?.ids || []).map(String).filter(Boolean))];
    if (!ids.length) {
      return res.status(400).json({ error: 'ids[] required' });
    }
    let rows = [];
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500);
      const placeholders = chunk.map(() => '?').join(',');
      rows.push(
        ...db
          .prepare(
            `SELECT id, user_id, status FROM scheduled_emails WHERE id IN (${placeholders})`,
          )
          .all(...chunk),
      );
    }
    if (!canSeeAll) rows = rows.filter((r) => r.user_id === req.user.id);
    const pending = rows.filter((r) => r.status === 'pending');
    if (!pending.length) {
      return res.status(404).json({ error: 'No pending scheduled emails found' });
    }
    const cancel = db.prepare(
      `UPDATE scheduled_emails SET status = 'cancelled'
       WHERE id = ? AND status = 'pending'`,
    );
    const tx = db.transaction(() => {
      for (const r of pending) cancel.run(r.id);
    });
    tx();
    res.json({ ok: true, cancelled: pending.length });
  },
);

/** Cancel a pending scheduled batch (or single row). */
router.post(
  '/scheduled/:id/cancel',
  authRequired,
  requirePermission('email:bulk_send'),
  (req, res) => {
    const id = req.params.id;
    const canSeeAll = roleHasPermission(req.user.role, 'leads:view_all');

    // Cancel by batch id or row id
    let rows = db
      .prepare(`SELECT * FROM scheduled_emails WHERE batch_id = ? OR id = ?`)
      .all(id, id);

    if (!canSeeAll) {
      rows = rows.filter((r) => r.user_id === req.user.id);
    }

    // Optional: only one campaign step within the batch
    const stepId = req.query.stepId ? String(req.query.stepId) : '';
    if (stepId) {
      rows = rows.filter((r) => r.campaign_step_id === stepId);
    }

    const pending = rows.filter((r) => r.status === 'pending');
    if (!pending.length) {
      return res.status(404).json({ error: 'No pending scheduled emails found' });
    }

    const cancel = db.prepare(
      `UPDATE scheduled_emails SET status = 'cancelled'
       WHERE id = ? AND status = 'pending'`,
    );
    const tx = db.transaction(() => {
      for (const r of pending) cancel.run(r.id);
    });
    tx();

    res.json({ ok: true, cancelled: pending.length });
  },
);

/** Per-lead Brevo email history (sends + open/click/reply events). */
router.get(
  '/leads/:id/history',
  authRequired,
  requireAnyPermission('leads:view_all', 'leads:view_own'),
  (req, res) => {
    const lead = db.prepare(`SELECT * FROM leads WHERE id = ?`).get(req.params.id);
    if (!lead) return res.status(404).json({ error: 'Lead not found' });
    if (!canAccessLead(req.user, lead)) {
      return res.status(403).json({ error: 'Permission denied' });
    }
    res.json(getLeadEmailHistory(lead.id));
  },
);

/** Full chronological conversation for a lead (same as Email replies thread modal). */
router.get(
  '/leads/:id/conversation',
  authRequired,
  requireAnyPermission('leads:view_all', 'leads:view_own'),
  (req, res) => {
    const lead = db.prepare(`SELECT * FROM leads WHERE id = ?`).get(req.params.id);
    if (!lead) return res.status(404).json({ error: 'Lead not found' });
    if (!canAccessLead(req.user, lead)) {
      return res.status(403).json({ error: 'Permission denied' });
    }
    const conversation = getLeadConversation(lead.id);
    if (!conversation) return res.status(404).json({ error: 'Conversation not found' });
    res.json(conversation);
  },
);

/** BD / CEO email performance (sent, delivered, opened, replies). */
router.get(
  '/performance',
  authRequired,
  requireAnyPermission('email:bulk_send', 'analytics:view_own', 'analytics:view_team', 'analytics:view_all'),
  (req, res) => {
    const canTeam =
      roleHasPermission(req.user.role, 'analytics:view_team') ||
      roleHasPermission(req.user.role, 'analytics:view_all');

    backfillLegacyEmailAccountIds();
    const accounts = listEmailAccounts({ activeOnly: true });
    let accountId = req.query.emailAccountId ? String(req.query.emailAccountId) : '';
    if (!accountId) {
      accountId = accounts.find((a) => a.is_default)?.id || accounts[0]?.id || '';
    }
    const account = accountId ? getEmailAccount(accountId) : null;

    // scope=account → all sends from this From address (default)
    // scope=me → only current user's sends from that account
    const scopeRaw = String(req.query.scope || 'account').trim().toLowerCase();
    let userId = null;
    if (scopeRaw === 'me') {
      userId = req.user.id;
    }
    if (canTeam && req.query.userId) {
      userId = String(req.query.userId);
    }

    // Default overall (all-time) so existing totals stay until a period/range is chosen.
    const bounds = resolveAnalyticsBounds({
      period: req.query.period || 'overall',
      from: req.query.from,
      to: req.query.to,
      fromYmd: req.query.fromYmd,
      toYmd: req.query.toYmd,
    });
    const isOverall = bounds.period === 'overall';
    const sentDateClause = isOverall
      ? ''
      : ` AND ${DT('m.sent_at')} >= datetime(?) AND ${DT('m.sent_at')} < datetime(?)`;
    const replyDateClause = isOverall
      ? ''
      : ` AND ${DT('r.received_at')} >= datetime(?) AND ${DT('r.received_at')} < datetime(?)`;

    const acct = emailAccountMatch(account, { alias: 'm' });
    const userClause = userId ? ' AND m.user_id = ?' : '';
    const msgParams = [...acct.params];
    if (userId) msgParams.push(userId);
    if (!isOverall) msgParams.push(bounds.from, bounds.to);

    const sent = db
      .prepare(
        `SELECT COUNT(*) AS c FROM email_messages m WHERE 1=1${acct.sql}${userClause}${sentDateClause}`,
      )
      .get(...msgParams).c;
    const delivered = db
      .prepare(
        `SELECT COUNT(*) AS c FROM email_messages m
         WHERE m.status != 'bounced'
           AND (
             m.status IN ('delivered', 'opened', 'replied')
             OR EXISTS (
               SELECT 1 FROM email_events e
               WHERE e.email_message_id = m.id AND e.event IN ('delivered', 'request')
             )
           )${acct.sql}${userClause}${sentDateClause}`,
      )
      .get(...msgParams).c;
    const opened = db
      .prepare(
        `SELECT COUNT(*) AS c FROM email_messages m
         WHERE COALESCE(m.open_count, 0) > 0${acct.sql}${userClause}${sentDateClause}`,
      )
      .get(...msgParams).c;
    const clicked = db
      .prepare(
        `SELECT COUNT(*) AS c FROM email_messages m
         WHERE COALESCE(m.click_count, 0) > 0${acct.sql}${userClause}${sentDateClause}`,
      )
      .get(...msgParams).c;
    const bounced = db
      .prepare(
        `SELECT COUNT(*) AS c FROM email_messages m
         WHERE m.status = 'bounced'${acct.sql}${userClause}${sentDateClause}`,
      )
      .get(...msgParams).c;
    const deferred = db
      .prepare(
        `SELECT COUNT(*) AS c FROM email_messages m
         WHERE m.status != 'bounced'
           AND (m.status = 'deferred' OR COALESCE(m.deferred_count, 0) > 0)${acct.sql}${userClause}${sentDateClause}`,
      )
      .get(...msgParams).c;

    const replyParams = [...acct.params];
    if (userId) replyParams.push(userId);
    if (!isOverall) replyParams.push(bounds.from, bounds.to);
    const replies = db
      .prepare(
        `SELECT COUNT(DISTINCT COALESCE(r.lead_id, r.id)) AS c FROM email_replies r
         WHERE COALESCE(r.is_auto_reply, 0) = 0
           AND EXISTS (
             SELECT 1 FROM email_messages m
             WHERE (m.id = r.email_message_id OR (r.email_message_id IS NULL AND m.lead_id = r.lead_id))
               ${acct.sql}${userClause}
           )${replyDateClause}`,
      )
      .get(...replyParams).c;

    const user = userId
      ? db.prepare(`SELECT id, name, email FROM users WHERE id = ?`).get(userId)
      : null;

    let team = [];
    if (canTeam && account) {
      const teamAcct = emailAccountMatch(account, { alias: 'm' });
      const teamSentDate = isOverall
        ? ''
        : ` AND ${DT('m.sent_at')} >= datetime(?) AND ${DT('m.sent_at')} < datetime(?)`;
      const teamReplyDate = isOverall
        ? ''
        : ` AND ${DT('r.received_at')} >= datetime(?) AND ${DT('r.received_at')} < datetime(?)`;
      const teamParams = [
        ...teamAcct.params,
        ...(isOverall ? [] : [bounds.from, bounds.to]),
        ...teamAcct.params,
        ...(isOverall ? [] : [bounds.from, bounds.to]),
        ...teamAcct.params,
        ...(isOverall ? [] : [bounds.from, bounds.to]),
        ...teamAcct.params,
        ...(isOverall ? [] : [bounds.from, bounds.to]),
        ...teamAcct.params,
        ...(isOverall ? [] : [bounds.from, bounds.to]),
      ];
      team = db
        .prepare(
          `SELECT u.id, u.name,
                  (SELECT COUNT(*) FROM email_messages m
                     WHERE m.user_id = u.id ${teamAcct.sql}${teamSentDate}) AS sent,
                  (SELECT COUNT(*) FROM email_messages m
                     WHERE m.user_id = u.id AND COALESCE(m.open_count, 0) > 0 ${teamAcct.sql}${teamSentDate}) AS opened,
                  (SELECT COUNT(*) FROM email_messages m
                     WHERE m.user_id = u.id AND COALESCE(m.click_count, 0) > 0 ${teamAcct.sql}${teamSentDate}) AS clicked,
                  (SELECT COUNT(*) FROM email_messages m
                     WHERE m.user_id = u.id AND m.status = 'bounced' ${teamAcct.sql}${teamSentDate}) AS bounced,
                  (SELECT COUNT(DISTINCT COALESCE(r.lead_id, r.id)) FROM email_replies r
                     WHERE COALESCE(r.is_auto_reply, 0) = 0
                       AND EXISTS (
                         SELECT 1 FROM email_messages m
                         WHERE m.user_id = u.id
                           AND (m.id = r.email_message_id OR (r.email_message_id IS NULL AND m.lead_id = r.lead_id))
                           ${teamAcct.sql}
                       )${teamReplyDate}) AS replies
           FROM users u
           WHERE u.role = 'telesales' AND u.is_active = 1
           ORDER BY u.name COLLATE NOCASE`,
        )
        .all(...teamParams);
    }

    // Daily rollup: how many emails went out (opened, clicked, bounced, replied) each calendar day.
    const byDayMap = new Map();
    const dayRows = db
      .prepare(
        `SELECT ${DAY_KARACHI('m.sent_at')} AS day,
                COUNT(*) AS sent,
                SUM(CASE WHEN COALESCE(m.open_count, 0) > 0 THEN 1 ELSE 0 END) AS opened,
                SUM(CASE WHEN COALESCE(m.click_count, 0) > 0 THEN 1 ELSE 0 END) AS clicked,
                SUM(CASE WHEN m.status = 'bounced' THEN 1 ELSE 0 END) AS bounced
         FROM email_messages m
         WHERE 1=1${acct.sql}${userClause}${sentDateClause}
         GROUP BY day
         HAVING day IS NOT NULL
         ORDER BY day DESC
         LIMIT 366`,
      )
      .all(...msgParams);
    for (const row of dayRows) {
      byDayMap.set(row.day, {
        day: row.day,
        sent: row.sent || 0,
        opened: row.opened || 0,
        clicked: row.clicked || 0,
        bounced: row.bounced || 0,
        replies: 0,
      });
    }
    const replyDayRows = db
      .prepare(
        `SELECT ${DAY_KARACHI('r.received_at')} AS day, COUNT(DISTINCT COALESCE(r.lead_id, r.id)) AS replies
         FROM email_replies r
         WHERE COALESCE(r.is_auto_reply, 0) = 0
           AND EXISTS (
             SELECT 1 FROM email_messages m
             WHERE (m.id = r.email_message_id OR (r.email_message_id IS NULL AND m.lead_id = r.lead_id))
               ${acct.sql}${userClause}
           )${replyDateClause}
         GROUP BY day
         HAVING day IS NOT NULL
         ORDER BY day DESC
         LIMIT 366`,
      )
      .all(...replyParams);
    for (const row of replyDayRows) {
      const cur = byDayMap.get(row.day) || {
        day: row.day,
        sent: 0,
        opened: 0,
        clicked: 0,
        bounced: 0,
        replies: 0,
      };
      cur.replies = row.replies || 0;
      byDayMap.set(row.day, cur);
    }
    const byDay = [...byDayMap.values()].sort((a, b) => String(b.day).localeCompare(String(a.day)));

    res.json({
      user,
      account,
      accounts,
      scope: userId ? 'me' : 'account',
      period: bounds.period,
      label: bounds.label,
      fromYmd: bounds.fromYmd,
      toYmd: bounds.toYmd,
      timezone: bounds.timezone,
      stats: {
        sent,
        delivered,
        opened,
        clicked,
        replies,
        bounced,
        deferred,
        openRate: sent ? Math.round((opened / sent) * 1000) / 10 : 0,
        clickRate: sent ? Math.round((clicked / sent) * 1000) / 10 : 0,
        replyRate: sent ? Math.round((replies / sent) * 1000) / 10 : 0,
        bounceRate: sent ? Math.round((bounced / sent) * 1000) / 10 : 0,
        deliveryRate: sent ? Math.round((delivered / sent) * 1000) / 10 : 0,
      },
      team,
      byDay,
    });
  },
);

/** Active sending accounts (for From dropdown). */
router.get(
  '/accounts',
  authRequired,
  requireAnyPermission('email:bulk_send', 'leads:update_any', 'leads:update_own', 'email:manage_accounts'),
  (req, res) => {
    const manage = roleHasPermission(req.user.role, 'email:manage_accounts');
    const rows = listEmailAccounts({ activeOnly: !manage });
    res.json({ accounts: rows });
  },
);

router.post(
  '/accounts',
  authRequired,
  requirePermission('email:manage_accounts'),
  (req, res) => {
    try {
      const account = createEmailAccount(req.body || {}, { userId: req.user.id });
      res.status(201).json(account);
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  },
);

router.patch(
  '/accounts/:id',
  authRequired,
  requirePermission('email:manage_accounts'),
  (req, res) => {
    try {
      const account = updateEmailAccount(req.params.id, req.body || {});
      res.json(account);
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  },
);

router.get(
  '/accounts/:id',
  authRequired,
  requirePermission('email:manage_accounts'),
  (req, res) => {
    const account = getEmailAccount(req.params.id);
    if (!account) return res.status(404).json({ error: 'Not found' });
    res.json(account);
  },
);

router.get(
  '/campaigns',
  authRequired,
  requirePermission('email:manage_campaigns'),
  (_req, res) => {
    res.json({
      campaigns: campaigns.listCampaigns(),
      contentCategories: campaigns.CONTENT_CATEGORIES.map((key) => ({
        key,
        label: campaigns.CONTENT_CATEGORY_LABELS[key],
      })),
      variantKeys: campaigns.VARIANT_KEYS,
    });
  },
);

router.get(
  '/campaigns/category-stats',
  authRequired,
  requirePermission('email:manage_campaigns'),
  (req, res) => {
    res.json(campaigns.getCategoryStats(req.query));
  },
);

router.get(
  '/campaigns/failed-summary',
  authRequired,
  requirePermission('email:manage_campaigns'),
  (_req, res) => {
    res.json(campaigns.listFailedCampaignSteps());
  },
);

router.post(
  '/campaigns',
  authRequired,
  requirePermission('email:manage_campaigns'),
  (req, res) => {
    try {
      const row = campaigns.createCampaign(req.body || {}, { userId: req.user.id });
      res.status(201).json(row);
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  },
);

router.get(
  '/campaigns/:id',
  authRequired,
  requirePermission('email:manage_campaigns'),
  (req, res) => {
    const row = campaigns.getCampaign(req.params.id);
    if (!row) return res.status(404).json({ error: 'Not found' });
    res.json(row);
  },
);

router.get(
  '/campaigns/:id/drilldown',
  authRequired,
  requirePermission('email:manage_campaigns'),
  (req, res) => {
    try {
      res.json(campaigns.getCampaignDrilldown(req.params.id, req.query.metric));
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  },
);

router.patch(
  '/campaigns/:id',
  authRequired,
  requirePermission('email:manage_campaigns'),
  (req, res) => {
    try {
      res.json(campaigns.updateCampaign(req.params.id, req.body || {}));
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  },
);

router.post(
  '/campaigns/:id/leads',
  authRequired,
  requirePermission('email:manage_campaigns'),
  (req, res) => {
    try {
      const { leadIds, emails } = req.body || {};
      res.json(
        campaigns.addLeads(req.params.id, leadIds, {
          user: req.user,
          emails,
        }),
      );
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  },
);

router.delete(
  '/campaigns/:id/leads/:leadId',
  authRequired,
  requirePermission('email:manage_campaigns'),
  (req, res) => {
    try {
      const removed = campaigns.removeLead(req.params.id, req.params.leadId);
      res.json({ ok: true, removed });
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  },
);

router.post(
  '/campaigns/:id/launch',
  authRequired,
  requirePermission('email:manage_campaigns'),
  (req, res) => {
    try {
      res.json(campaigns.launchCampaign(req.params.id, { userId: req.user.id }));
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  },
);

router.post(
  '/campaigns/:id/resume',
  authRequired,
  requirePermission('email:manage_campaigns'),
  (req, res) => {
    try {
      res.json(campaigns.resumeCampaign(req.params.id, { userId: req.user.id }));
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  },
);

router.post(
  '/campaigns/:id/send-now',
  authRequired,
  requirePermission('email:manage_campaigns'),
  async (req, res) => {
    try {
      const campaignRow = db
        .prepare(`SELECT id, status FROM email_campaigns WHERE id = ?`)
        .get(req.params.id);
      if (!campaignRow) {
        return res.status(404).json({ error: 'Campaign not found' });
      }

      let launchResult = null;
      // Draft/paused: launch (schedule) first, then dispatch the first wave immediately
      if (campaignRow.status === 'draft' || campaignRow.status === 'paused') {
        launchResult = campaigns.launchCampaign(req.params.id, { userId: req.user.id });
      }

      const bumped = campaigns.bumpNextCampaignWaveDue(req.params.id);
      const processed = await processDueScheduledEmails();
      const campaign = campaigns.getCampaign(req.params.id);
      res.json({ ok: true, bumped, processed, launched: Boolean(launchResult), launch: launchResult, campaign });
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  },
);

router.post(
  '/campaigns/:id/steps/:stepId/retry',
  authRequired,
  requirePermission('email:manage_campaigns'),
  async (req, res) => {
    try {
      const mode = req.body?.mode === 'schedule' ? 'schedule' : 'now';
      const scheduledAt = req.body?.scheduledAt || null;
      const result = campaigns.retryFailedCampaignStep(req.params.id, req.params.stepId, {
        mode,
        scheduledAt,
      });
      let processed = 0;
      if (mode === 'now') {
        processed = await processDueScheduledEmails();
      }
      const campaign = campaigns.getCampaign(req.params.id);
      res.json({ ...result, processed, campaign });
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  },
);

router.post(
  '/campaigns/:id/pause',
  authRequired,
  requirePermission('email:manage_campaigns'),
  (req, res) => {
    try {
      res.json(campaigns.pauseCampaign(req.params.id));
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  },
);

router.post(
  '/campaigns/:id/cancel',
  authRequired,
  requirePermission('email:manage_campaigns'),
  (req, res) => {
    try {
      res.json(campaigns.cancelCampaign(req.params.id));
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  },
);

export default router;
