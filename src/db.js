import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.join(__dirname, '..', 'data');
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });

const dbPath = process.env.DATABASE_PATH || path.join(dataDir, 'crm.db');
export const db = new Database(dbPath);

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

export function migrate() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      name TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('ceo','manager','telesales','chat_support','caller')),
      phone TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_by TEXT
    );

    CREATE TABLE IF NOT EXISTS leads (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT,
      phone TEXT,
      company TEXT,
      country TEXT,
      source TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'uncontacted',
      assigned_to TEXT REFERENCES users(id) ON DELETE SET NULL,
      assigned_at TEXT,
      assigned_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      bmgenie_user_id TEXT,
      estimated_value REAL DEFAULT 0,
      notes TEXT,
      next_follow_up_at TEXT,
      converted_at TEXT,
      lost_reason TEXT,
      import_batch_id TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_leads_source ON leads(source);
    CREATE INDEX IF NOT EXISTS idx_leads_status ON leads(status);
    CREATE INDEX IF NOT EXISTS idx_leads_assigned ON leads(assigned_to);
    CREATE INDEX IF NOT EXISTS idx_leads_follow_up ON leads(next_follow_up_at);

    CREATE TABLE IF NOT EXISTS lead_activities (
      id TEXT PRIMARY KEY,
      lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      type TEXT NOT NULL,
      summary TEXT NOT NULL,
      outcome TEXT,
      next_follow_up_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_activities_lead ON lead_activities(lead_id);

    CREATE TABLE IF NOT EXISTS follow_ups (
      id TEXT PRIMARY KEY,
      lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      assigned_to TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      due_at TEXT NOT NULL,
      note TEXT,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','completed','cancelled','overdue')),
      completed_at TEXT,
      created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_followups_assignee ON follow_ups(assigned_to, status);
    CREATE INDEX IF NOT EXISTS idx_followups_due ON follow_ups(due_at);

    CREATE TABLE IF NOT EXISTS import_batches (
      id TEXT PRIMARY KEY,
      filename TEXT,
      source_label TEXT DEFAULT 'csv_import',
      row_count INTEGER DEFAULT 0,
      imported_count INTEGER DEFAULT 0,
      skipped_count INTEGER DEFAULT 0,
      uploaded_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS revenue_events (
      id TEXT PRIMARY KEY,
      lead_id TEXT REFERENCES leads(id) ON DELETE SET NULL,
      amount REAL NOT NULL,
      currency TEXT NOT NULL DEFAULT 'USD',
      label TEXT,
      recorded_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      occurred_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS lead_employees (
      id TEXT PRIMARY KEY,
      lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      phone TEXT,
      email TEXT,
      job_title TEXT,
      notes TEXT,
      created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_lead_employees_lead ON lead_employees(lead_id);

    CREATE TABLE IF NOT EXISTS demo_bookings (
      id TEXT PRIMARY KEY,
      lead_id TEXT REFERENCES leads(id) ON DELETE SET NULL,
      name TEXT,
      email TEXT,
      phone TEXT,
      scheduled_at TEXT,
      timezone TEXT,
      duration_minutes INTEGER,
      calendly_event_uri TEXT,
      calendly_invitee_uri TEXT,
      status TEXT NOT NULL DEFAULT 'scheduled',
      questions_json TEXT,
      raw_json TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_demo_bookings_scheduled ON demo_bookings(scheduled_at);
    CREATE INDEX IF NOT EXISTS idx_demo_bookings_email ON demo_bookings(email);

    CREATE TABLE IF NOT EXISTS chat_threads (
      id TEXT PRIMARY KEY,
      provider TEXT NOT NULL DEFAULT 'tawk',
      external_chat_id TEXT NOT NULL,
      visitor_name TEXT,
      visitor_email TEXT,
      bmgenie_user_id TEXT,
      lead_id TEXT REFERENCES leads(id) ON DELETE SET NULL,
      status TEXT NOT NULL DEFAULT 'open',
      page_url TEXT,
      preview TEXT,
      transcript_json TEXT,
      started_at TEXT,
      ended_at TEXT,
      tawk_property_id TEXT,
      raw_json TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(provider, external_chat_id)
    );

    CREATE INDEX IF NOT EXISTS idx_chat_threads_started ON chat_threads(started_at);
    CREATE INDEX IF NOT EXISTS idx_chat_threads_status ON chat_threads(status);
  `);

  // Additive columns for telesales lead-gen (safe on existing DBs)
  const leadAlters = [
    `ALTER TABLE leads ADD COLUMN state TEXT`,
    `ALTER TABLE leads ADD COLUMN job_title TEXT`,
    `ALTER TABLE leads ADD COLUMN created_by TEXT REFERENCES users(id) ON DELETE SET NULL`,
    `ALTER TABLE leads ADD COLUMN industry TEXT`,
    `ALTER TABLE leads ADD COLUMN contact_format TEXT DEFAULT 'company'`,
    `ALTER TABLE leads ADD COLUMN metadata TEXT`,
    `ALTER TABLE leads ADD COLUMN signed_up_at TEXT`,
    `ALTER TABLE leads ADD COLUMN date_added TEXT`,
    `ALTER TABLE leads ADD COLUMN last_emailed_at TEXT`,
    `ALTER TABLE leads ADD COLUMN email_open_count INTEGER DEFAULT 0`,
    `ALTER TABLE leads ADD COLUMN email_click_count INTEGER DEFAULT 0`,
    `ALTER TABLE leads ADD COLUMN email_reply_count INTEGER DEFAULT 0`,
    `ALTER TABLE leads ADD COLUMN last_email_opened_at TEXT`,
    `ALTER TABLE leads ADD COLUMN last_email_replied_at TEXT`,
    `ALTER TABLE leads ADD COLUMN archived_at TEXT`,
    `ALTER TABLE leads ADD COLUMN last_contacted_at TEXT`,
    `ALTER TABLE leads ADD COLUMN linkedin_connection_sent INTEGER DEFAULT 0`,
    `ALTER TABLE leads ADD COLUMN linkedin_connection_accepted INTEGER DEFAULT 0`,
    `ALTER TABLE leads ADD COLUMN linkedin_messages_sent INTEGER DEFAULT 0`,
    `ALTER TABLE leads ADD COLUMN linkedin_replies INTEGER DEFAULT 0`,
    `ALTER TABLE leads ADD COLUMN linkedin_followups_sent INTEGER DEFAULT 0`,
    `ALTER TABLE leads ADD COLUMN linkedin_meetings INTEGER DEFAULT 0`,
    `ALTER TABLE leads ADD COLUMN business_type TEXT`,
    `ALTER TABLE leads ADD COLUMN linkedin_url TEXT`,
    `ALTER TABLE leads ADD COLUMN times_added INTEGER DEFAULT 1`,
    `ALTER TABLE leads ADD COLUMN city TEXT`,
  ];
  for (const sql of leadAlters) {
    try {
      db.exec(sql);
    } catch {
      /* column already exists */
    }
  }

  try {
    db.exec(
      `UPDATE leads SET times_added = 1 WHERE times_added IS NULL OR times_added < 1`,
    );
  } catch {
    /* ignore */
  }

  // Backfill city from product-ingest metadata when column is empty
  try {
    db.exec(`
      UPDATE leads
      SET city = TRIM(json_extract(metadata, '$.city'))
      WHERE (city IS NULL OR TRIM(city) = '')
        AND metadata IS NOT NULL
        AND TRIM(COALESCE(json_extract(metadata, '$.city'), '')) != ''
    `);
  } catch {
    /* ignore — older SQLite / bad JSON */
  }

  // Soft-archive test + Pakistan product-queue leads so BD/CEO queues stay clean
  try {
    db.exec(`
      UPDATE leads
      SET archived_at = COALESCE(NULLIF(archived_at, ''), datetime('now')),
          updated_at = datetime('now'),
          notes = CASE
            WHEN notes IS NULL OR notes = '' THEN 'Auto-archived: test account or Pakistan (not for BD outreach)'
            WHEN notes LIKE '%Auto-archived: test account or Pakistan%' THEN notes
            ELSE notes || ' | Auto-archived: test account or Pakistan (not for BD outreach)'
          END
      WHERE (archived_at IS NULL OR archived_at = '')
        AND source IN (
          'signup_no_listing',
          'free_credit_no_purchase',
          'purchased_no_repurchase',
          'checkout_abandoned',
          'revision_requested'
        )
        AND (
          LOWER(TRIM(COALESCE(email, ''))) LIKE '%@bmgenie.ai'
          OR LOWER(TRIM(COALESCE(email, ''))) LIKE '%@benchmarkstudio.biz'
          OR LOWER(TRIM(COALESCE(email, ''))) LIKE '%test%'
          OR LOWER(TRIM(COALESCE(email, ''))) LIKE '%demo%'
          OR LOWER(TRIM(COALESCE(email, ''))) LIKE '%+qa%'
          OR LOWER(TRIM(COALESCE(email, ''))) LIKE '%e2e%'
          OR LOWER(TRIM(COALESCE(email, ''))) LIKE '%smoke%'
          OR LOWER(TRIM(COALESCE(name, ''))) LIKE '%test%'
          OR LOWER(TRIM(COALESCE(name, ''))) LIKE '%internal%'
          OR LOWER(TRIM(COALESCE(country, ''))) IN ('pk', 'pak', 'pakistan')
          OR LOWER(TRIM(COALESCE(country, ''))) LIKE 'pakistan%'
        )
    `);
  } catch {
    /* ignore */
  }

  // Mis-logged LinkedIn activities on Facebook / Instagram leads → correct platform types
  try {
    db.exec(`
      UPDATE lead_activities
      SET type = CASE
        WHEN type IN ('linkedin_message', 'linkedin', 'linkedin_followup', 'linkedin_connection_sent')
          THEN 'facebook_message'
        WHEN type IN ('linkedin_reply', 'linkedin_connection_accepted')
          THEN 'facebook_reply'
        ELSE type
      END
      WHERE type LIKE 'linkedin%'
        AND lead_id IN (SELECT id FROM leads WHERE source = 'facebook')
    `);
    db.exec(`
      UPDATE lead_activities
      SET type = CASE
        WHEN type IN ('linkedin_message', 'linkedin', 'linkedin_followup', 'linkedin_connection_sent')
          THEN 'instagram_message'
        WHEN type IN ('linkedin_reply', 'linkedin_connection_accepted')
          THEN 'instagram_reply'
        ELSE type
      END
      WHERE type LIKE 'linkedin%'
        AND lead_id IN (SELECT id FROM leads WHERE source = 'instagram')
    `);
    db.exec(`
      UPDATE leads SET
        linkedin_connection_sent = 0,
        linkedin_connection_accepted = 0,
        linkedin_messages_sent = 0,
        linkedin_replies = 0,
        linkedin_followups_sent = 0,
        linkedin_meetings = 0
      WHERE source IN ('facebook', 'instagram')
    `);
  } catch {
    /* ignore */
  }

  try {
    db.exec(
      `UPDATE leads SET signed_up_at = created_at WHERE signed_up_at IS NULL OR TRIM(signed_up_at) = ''`,
    );
  } catch {
    /* ignore */
  }

  try {
    db.exec(
      `UPDATE leads SET date_added = created_at WHERE date_added IS NULL OR TRIM(date_added) = ''`,
    );
  } catch {
    /* ignore */
  }

  // Backfill last_emailed_at from legacy email_sent activities (once)
  try {
    db.exec(`
      UPDATE leads
      SET last_emailed_at = (
        SELECT MAX(a.created_at) FROM lead_activities a
        WHERE a.lead_id = leads.id AND a.type IN ('email_sent', 'email')
      )
      WHERE last_emailed_at IS NULL
        AND EXISTS (
          SELECT 1 FROM lead_activities a
          WHERE a.lead_id = leads.id AND a.type IN ('email_sent', 'email')
        )
    `);
  } catch {
    /* ignore */
  }

  const chatAlters = [
    `ALTER TABLE chat_threads ADD COLUMN crm_replies_json TEXT`,
    `ALTER TABLE chat_threads ADD COLUMN visitor_country TEXT`,
    `ALTER TABLE chat_threads ADD COLUMN visitor_city TEXT`,
    `ALTER TABLE chat_threads ADD COLUMN mode TEXT DEFAULT 'ai'`,
    `ALTER TABLE chat_threads ADD COLUMN handoff_at TEXT`,
    `ALTER TABLE chat_threads ADD COLUMN assigned_to_user_id TEXT REFERENCES users(id) ON DELETE SET NULL`,
    `ALTER TABLE chat_threads ADD COLUMN assigned_at TEXT`,
  ];
  for (const sql of chatAlters) {
    try {
      db.exec(sql);
    } catch {
      /* column already exists */
    }
  }

  // Cold-email schedule queue (additive — safe on existing DBs)
  db.exec(`
    CREATE TABLE IF NOT EXISTS scheduled_emails (
      id TEXT PRIMARY KEY,
      batch_id TEXT NOT NULL,
      lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      subject TEXT,
      html_content TEXT,
      text_content TEXT,
      template_id TEXT,
      sync_to_brevo INTEGER NOT NULL DEFAULT 1,
      scheduled_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK(status IN ('pending','sending','sent','failed','cancelled')),
      error TEXT,
      sent_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_scheduled_emails_due
      ON scheduled_emails(status, scheduled_at);
    CREATE INDEX IF NOT EXISTS idx_scheduled_emails_batch
      ON scheduled_emails(batch_id);
    CREATE INDEX IF NOT EXISTS idx_scheduled_emails_user
      ON scheduled_emails(user_id, status);

    CREATE TABLE IF NOT EXISTS email_messages (
      id TEXT PRIMARY KEY,
      lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      brevo_message_id TEXT,
      subject TEXT,
      to_email TEXT,
      template_id TEXT,
      source TEXT DEFAULT 'transactional',
      status TEXT NOT NULL DEFAULT 'sent',
      open_count INTEGER NOT NULL DEFAULT 0,
      click_count INTEGER NOT NULL DEFAULT 0,
      reply_count INTEGER NOT NULL DEFAULT 0,
      last_opened_at TEXT,
      last_clicked_at TEXT,
      last_replied_at TEXT,
      sent_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_email_messages_lead ON email_messages(lead_id, sent_at);
    CREATE INDEX IF NOT EXISTS idx_email_messages_brevo ON email_messages(brevo_message_id);
    CREATE INDEX IF NOT EXISTS idx_email_messages_to ON email_messages(to_email);

    CREATE TABLE IF NOT EXISTS email_events (
      id TEXT PRIMARY KEY,
      lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      email_message_id TEXT REFERENCES email_messages(id) ON DELETE SET NULL,
      brevo_message_id TEXT,
      event TEXT NOT NULL,
      email TEXT,
      subject TEXT,
      occurred_at TEXT NOT NULL DEFAULT (datetime('now')),
      dedupe_key TEXT UNIQUE,
      raw_json TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_email_events_lead ON email_events(lead_id, occurred_at);
    CREATE INDEX IF NOT EXISTS idx_email_events_event ON email_events(event);

    CREATE TABLE IF NOT EXISTS email_replies (
      id TEXT PRIMARY KEY,
      lead_id TEXT REFERENCES leads(id) ON DELETE SET NULL,
      email_message_id TEXT REFERENCES email_messages(id) ON DELETE SET NULL,
      provider_message_id TEXT,
      in_reply_to TEXT,
      from_email TEXT,
      from_name TEXT,
      to_emails TEXT,
      subject TEXT,
      body_text TEXT,
      body_html TEXT,
      body_markdown TEXT,
      spam_score REAL,
      source TEXT NOT NULL DEFAULT 'brevo_inbound'
        CHECK(source IN ('brevo_inbound','brevo_event','sender_mailbox')),
      read_at TEXT,
      received_at TEXT NOT NULL DEFAULT (datetime('now')),
      raw_json TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_email_replies_provider
      ON email_replies(provider_message_id)
      WHERE provider_message_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_email_replies_lead ON email_replies(lead_id, received_at);
    CREATE INDEX IF NOT EXISTS idx_email_replies_unread
      ON email_replies(read_at, received_at)
      WHERE read_at IS NULL;
  `);

  const emailMessageAlters = [
    `ALTER TABLE email_messages ADD COLUMN html_content TEXT`,
    `ALTER TABLE email_messages ADD COLUMN text_content TEXT`,
    `ALTER TABLE email_messages ADD COLUMN parent_reply_id TEXT`,
  ];
  for (const sql of emailMessageAlters) {
    try {
      db.exec(sql);
    } catch {
      /* column already exists */
    }
  }

  // Allow sender_mailbox source for replies that landed on magic.retouching@ inbox
  try {
    const row = db
      .prepare(`SELECT sql FROM sqlite_master WHERE type='table' AND name='email_replies'`)
      .get();
    const sql = String(row?.sql || '');
    if (sql && !sql.includes("'sender_mailbox'")) {
      db.exec(`
        CREATE TABLE email_replies_mig (
          id TEXT PRIMARY KEY,
          lead_id TEXT REFERENCES leads(id) ON DELETE SET NULL,
          email_message_id TEXT REFERENCES email_messages(id) ON DELETE SET NULL,
          provider_message_id TEXT,
          in_reply_to TEXT,
          from_email TEXT,
          from_name TEXT,
          to_emails TEXT,
          subject TEXT,
          body_text TEXT,
          body_html TEXT,
          body_markdown TEXT,
          spam_score REAL,
          source TEXT NOT NULL DEFAULT 'brevo_inbound'
            CHECK(source IN ('brevo_inbound','brevo_event','sender_mailbox')),
          read_at TEXT,
          received_at TEXT NOT NULL DEFAULT (datetime('now')),
          raw_json TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        INSERT INTO email_replies_mig (
          id, lead_id, email_message_id, provider_message_id, in_reply_to,
          from_email, from_name, to_emails, subject, body_text, body_html, body_markdown,
          spam_score, source, read_at, received_at, raw_json, created_at
        )
        SELECT
          id, lead_id, email_message_id, provider_message_id, in_reply_to,
          from_email, from_name, to_emails, subject, body_text, body_html, body_markdown,
          spam_score, source, read_at, received_at, raw_json, created_at
        FROM email_replies;
        DROP TABLE email_replies;
        ALTER TABLE email_replies_mig RENAME TO email_replies;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_email_replies_provider
          ON email_replies(provider_message_id)
          WHERE provider_message_id IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_email_replies_lead ON email_replies(lead_id, received_at);
        CREATE INDEX IF NOT EXISTS idx_email_replies_unread
          ON email_replies(read_at, received_at)
          WHERE read_at IS NULL;
      `);
    }
  } catch (err) {
    console.warn('[migrate] email_replies sender_mailbox source:', err.message);
  }

  // Schema meta for one-time data migrations
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);

  const metaGet = db.prepare(`SELECT value FROM schema_meta WHERE key = ?`);
  const metaSet = db.prepare(
    `INSERT INTO schema_meta (key, value, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`,
  );

  // Expand users.role CHECK to include chat_support (SQLite cannot ALTER CHECK)
  if (!metaGet.get('users_role_chat_support_v1')?.value) {
    try {
      db.pragma('foreign_keys = OFF');
      db.exec(`
        CREATE TABLE users_mig (
          id TEXT PRIMARY KEY,
          email TEXT NOT NULL UNIQUE COLLATE NOCASE,
          password_hash TEXT NOT NULL,
          name TEXT NOT NULL,
          role TEXT NOT NULL CHECK(role IN ('ceo','manager','telesales','chat_support','caller')),
          phone TEXT,
          is_active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          created_by TEXT
        );
        INSERT INTO users_mig (
          id, email, password_hash, name, role, phone, is_active, created_at, updated_at, created_by
        )
        SELECT id, email, password_hash, name, role, phone, is_active, created_at, updated_at, created_by
        FROM users;
        DROP TABLE users;
        ALTER TABLE users_mig RENAME TO users;
      `);
      db.pragma('foreign_keys = ON');
      metaSet.run('users_role_chat_support_v1', '1');
    } catch (err) {
      db.pragma('foreign_keys = ON');
      console.warn('[migrate] users_role_chat_support_v1:', err.message);
    }
  }

  // Expand users.role CHECK to include caller (SQLite cannot ALTER CHECK)
  if (!metaGet.get('users_role_caller_v1')?.value) {
    try {
      db.pragma('foreign_keys = OFF');
      db.exec(`
        CREATE TABLE users_mig (
          id TEXT PRIMARY KEY,
          email TEXT NOT NULL UNIQUE COLLATE NOCASE,
          password_hash TEXT NOT NULL,
          name TEXT NOT NULL,
          role TEXT NOT NULL CHECK(role IN ('ceo','manager','telesales','chat_support','caller')),
          phone TEXT,
          is_active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          created_by TEXT
        );
        INSERT INTO users_mig (
          id, email, password_hash, name, role, phone, is_active, created_at, updated_at, created_by
        )
        SELECT id, email, password_hash, name, role, phone, is_active, created_at, updated_at, created_by
        FROM users;
        DROP TABLE users;
        ALTER TABLE users_mig RENAME TO users;
      `);
      db.pragma('foreign_keys = ON');
      metaSet.run('users_role_caller_v1', '1');
    } catch (err) {
      db.pragma('foreign_keys = ON');
      console.warn('[migrate] users_role_caller_v1:', err.message);
    }
  }

  // One-time: oldest dispositions → prior funnel stages
  if (!metaGet.get('status_funnel_v1')?.value) {
    const v1 = [
      `UPDATE leads SET status = 'qualified' WHERE status IN ('new')`,
      `UPDATE leads SET status = 'conversation' WHERE status IN ('interested','neutral','follow_up_scheduled')`,
      `UPDATE leads SET status = 'lost' WHERE status = 'not_interested'`,
      `UPDATE leads SET status = 'paid' WHERE status = 'converted'`,
    ];
    for (const sql of v1) {
      try {
        db.exec(sql);
      } catch {
        /* ignore */
      }
    }
    metaSet.run('status_funnel_v1', '1');
  }

  // One-time: prior funnel → conversion funnel (unique-lead stages)
  // Must NOT re-run: new mid-funnel "qualified" must stay qualified.
  if (!metaGet.get('status_funnel_v2')?.value) {
    const v2 = [
      `UPDATE leads SET status = 'uncontacted' WHERE status = 'qualified'`,
      `UPDATE leads SET status = 'engaged' WHERE status = 'conversation'`,
      `UPDATE leads SET status = 'demo_scheduled' WHERE status = 'demo_booked'`,
      `UPDATE leads SET status = 'nurture' WHERE status = 'lost'`,
    ];
    for (const sql of v2) {
      try {
        db.exec(sql);
      } catch {
        /* ignore */
      }
    }
    metaSet.run('status_funnel_v2', '1');
  }

  // Multi-sender accounts + in-CRM campaigns
  db.exec(`
    CREATE TABLE IF NOT EXISTS email_accounts (
      id TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      name TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      is_default INTEGER NOT NULL DEFAULT 0,
      verified INTEGER NOT NULL DEFAULT 0,
      imap_host TEXT,
      imap_port INTEGER,
      imap_user TEXT,
      imap_pass TEXT,
      imap_enabled INTEGER NOT NULL DEFAULT 0,
      created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_email_accounts_active
      ON email_accounts(is_active, is_default);

    CREATE TABLE IF NOT EXISTS email_campaigns (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft'
        CHECK(status IN ('draft','active','paused','completed','cancelled')),
      email_account_id TEXT REFERENCES email_accounts(id) ON DELETE SET NULL,
      created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      launched_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_email_campaigns_status
      ON email_campaigns(status, created_at);

    CREATE TABLE IF NOT EXISTS email_campaign_steps (
      id TEXT PRIMARY KEY,
      campaign_id TEXT NOT NULL REFERENCES email_campaigns(id) ON DELETE CASCADE,
      step_order INTEGER NOT NULL DEFAULT 1,
      delay_days INTEGER NOT NULL DEFAULT 0,
      subject TEXT,
      html_content TEXT,
      text_content TEXT,
      template_id TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_email_campaign_steps_campaign
      ON email_campaign_steps(campaign_id, step_order);

    CREATE TABLE IF NOT EXISTS email_campaign_leads (
      id TEXT PRIMARY KEY,
      campaign_id TEXT NOT NULL REFERENCES email_campaigns(id) ON DELETE CASCADE,
      lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK(status IN ('pending','active','completed','stopped','failed')),
      stopped_reason TEXT,
      enrolled_at TEXT NOT NULL DEFAULT (datetime('now')),
      completed_at TEXT,
      UNIQUE(campaign_id, lead_id)
    );
    CREATE INDEX IF NOT EXISTS idx_email_campaign_leads_campaign
      ON email_campaign_leads(campaign_id, status);
    CREATE INDEX IF NOT EXISTS idx_email_campaign_leads_lead
      ON email_campaign_leads(lead_id);
  `);

  const scheduledAlters = [
    `ALTER TABLE scheduled_emails ADD COLUMN email_account_id TEXT`,
    `ALTER TABLE scheduled_emails ADD COLUMN campaign_id TEXT`,
    `ALTER TABLE scheduled_emails ADD COLUMN campaign_step_id TEXT`,
  ];
  for (const sql of scheduledAlters) {
    try {
      db.exec(sql);
    } catch {
      /* column already exists */
    }
  }

  try {
    db.exec(`ALTER TABLE email_messages ADD COLUMN email_account_id TEXT`);
  } catch {
    /* exists */
  }

  try {
    db.exec(`ALTER TABLE email_campaign_steps ADD COLUMN content_category TEXT`);
  } catch {
    /* exists */
  }

  try {
    db.exec(`ALTER TABLE email_campaign_leads ADD COLUMN variant_key TEXT`);
  } catch {
    /* exists */
  }

  try {
    db.exec(
      `ALTER TABLE email_campaigns ADD COLUMN timezone TEXT NOT NULL DEFAULT 'America/New_York'`,
    );
  } catch {
    /* exists */
  }

  try {
    db.exec(`ALTER TABLE email_campaigns ADD COLUMN send_hour INTEGER NOT NULL DEFAULT 9`);
  } catch {
    /* exists */
  }

  try {
    db.exec(`ALTER TABLE email_campaigns ADD COLUMN send_minute INTEGER NOT NULL DEFAULT 0`);
  } catch {
    /* exists */
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS call_bookings (
      id TEXT PRIMARY KEY,
      lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      booked_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      name TEXT,
      email TEXT,
      phone TEXT,
      company TEXT,
      scheduled_at TEXT NOT NULL,
      timezone TEXT NOT NULL DEFAULT 'America/Los_Angeles',
      notes TEXT,
      status TEXT NOT NULL DEFAULT 'scheduled'
        CHECK(status IN ('scheduled','completed','cancelled','no_show')),
      notify_sent_at TEXT,
      notify_error TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_call_bookings_scheduled
      ON call_bookings(status, scheduled_at);
    CREATE INDEX IF NOT EXISTS idx_call_bookings_lead
      ON call_bookings(lead_id);
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS email_campaign_step_variants (
      id TEXT PRIMARY KEY,
      campaign_step_id TEXT NOT NULL REFERENCES email_campaign_steps(id) ON DELETE CASCADE,
      variant_key TEXT NOT NULL,
      label TEXT,
      content_category TEXT,
      subject TEXT,
      html_content TEXT,
      text_content TEXT,
      template_id TEXT,
      weight_pct REAL NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(campaign_step_id, variant_key)
    );
    CREATE INDEX IF NOT EXISTS idx_campaign_step_variants_step
      ON email_campaign_step_variants(campaign_step_id, sort_order);
  `);

  const scheduledVariantAlters = [
    `ALTER TABLE scheduled_emails ADD COLUMN campaign_variant_id TEXT`,
    `ALTER TABLE scheduled_emails ADD COLUMN variant_key TEXT`,
  ];
  for (const sql of scheduledVariantAlters) {
    try {
      db.exec(sql);
    } catch {
      /* exists */
    }
  }

  const messageCampaignAlters = [
    `ALTER TABLE email_messages ADD COLUMN campaign_id TEXT`,
    `ALTER TABLE email_messages ADD COLUMN campaign_step_id TEXT`,
    `ALTER TABLE email_messages ADD COLUMN campaign_variant_id TEXT`,
    `ALTER TABLE email_messages ADD COLUMN variant_key TEXT`,
  ];
  for (const sql of messageCampaignAlters) {
    try {
      db.exec(sql);
    } catch {
      /* column already exists */
    }
  }
  try {
    db.exec(
      `CREATE INDEX IF NOT EXISTS idx_email_messages_campaign
         ON email_messages(campaign_id, sent_at)`,
    );
  } catch {
    /* ignore */
  }

  // Link historical campaign sends (scheduled → email_messages) when possible.
  if (!metaGet.get('email_messages_campaign_backfill_v1')?.value) {
    try {
      db.exec(`
        UPDATE email_messages AS m
        SET
          campaign_id = (
            SELECT s.campaign_id
            FROM scheduled_emails s
            WHERE s.lead_id = m.lead_id
              AND s.campaign_id IS NOT NULL
              AND s.status = 'sent'
              AND COALESCE(s.subject, '') = COALESCE(m.subject, '')
            ORDER BY s.sent_at DESC
            LIMIT 1
          ),
          campaign_step_id = (
            SELECT s.campaign_step_id
            FROM scheduled_emails s
            WHERE s.lead_id = m.lead_id
              AND s.campaign_id IS NOT NULL
              AND s.status = 'sent'
              AND COALESCE(s.subject, '') = COALESCE(m.subject, '')
            ORDER BY s.sent_at DESC
            LIMIT 1
          )
        WHERE m.campaign_id IS NULL
          AND m.source = 'campaign'
      `);
      metaSet.run('email_messages_campaign_backfill_v1', '1');
    } catch (err) {
      console.warn('[migrate] email_messages_campaign_backfill_v1:', err.message);
      try {
        metaSet.run('email_messages_campaign_backfill_v1', '1');
      } catch {
        /* ignore */
      }
    }
  }

  // Separate Instantly warm-up / noise from real campaign replies in Email inbox
  try {
    db.exec(`ALTER TABLE email_replies ADD COLUMN inbox_kind TEXT`);
  } catch {
    /* column already exists */
  }
  try {
    db.exec(
      `CREATE INDEX IF NOT EXISTS idx_email_replies_inbox_kind ON email_replies(inbox_kind, received_at)`,
    );
  } catch {
    /* ignore */
  }
  if (!metaGet.get('email_replies_inbox_kind_backfill_v1')?.value) {
    try {
      db.exec(`
        UPDATE email_replies
        SET inbox_kind = 'campaign'
        WHERE email_message_id IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM email_messages m
            WHERE m.id = email_replies.email_message_id
              AND m.campaign_id IS NOT NULL
              AND TRIM(m.campaign_id) != ''
          );

        UPDATE email_replies
        SET inbox_kind = 'warmup'
        WHERE inbox_kind IS NULL OR TRIM(COALESCE(inbox_kind, '')) = '';
      `);
      metaSet.run('email_replies_inbox_kind_backfill_v1', '1');
    } catch (err) {
      console.warn('[migrate] email_replies_inbox_kind_backfill_v1:', err.message);
      try {
        metaSet.run('email_replies_inbox_kind_backfill_v1', '1');
      } catch {
        /* ignore */
      }
    }
  }

  // Seed default account from BREVO_SENDER_EMAIL once
  if (!metaGet.get('email_accounts_seed_v1')?.value) {
    try {
      const envEmail = (process.env.BREVO_SENDER_EMAIL || '').trim().toLowerCase();
      const envName = (process.env.BREVO_SENDER_NAME || 'BMGenie Sales').trim();
      if (envEmail) {
        const existing = db
          .prepare(`SELECT id FROM email_accounts WHERE lower(email) = ?`)
          .get(envEmail);
        if (!existing) {
          const id = `ea_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
          db.prepare(
            `INSERT INTO email_accounts (
               id, label, email, name, is_active, is_default, verified
             ) VALUES (?, ?, ?, ?, 1, 1, 1)`,
          ).run(id, envName || envEmail, envEmail, envName || envEmail);
        }
      }
      metaSet.run('email_accounts_seed_v1', '1');
    } catch (err) {
      console.warn('[migrate] email_accounts_seed_v1:', err.message);
    }
  }

  // Global email suppression list (hard bounces, spam complaints, unsubscribes, manual)
  db.exec(`
    CREATE TABLE IF NOT EXISTS email_suppressions (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      reason TEXT NOT NULL CHECK(reason IN ('hard_bounce','spam','unsubscribed','manual')),
      source TEXT,
      lead_id TEXT REFERENCES leads(id) ON DELETE SET NULL,
      notes TEXT,
      created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_email_suppressions_email
      ON email_suppressions(email);
    CREATE INDEX IF NOT EXISTS idx_email_suppressions_reason
      ON email_suppressions(reason);

    CREATE TABLE IF NOT EXISTS email_campaign_accounts (
      campaign_id TEXT NOT NULL REFERENCES email_campaigns(id) ON DELETE CASCADE,
      email_account_id TEXT NOT NULL REFERENCES email_accounts(id) ON DELETE CASCADE,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (campaign_id, email_account_id)
    );
    CREATE INDEX IF NOT EXISTS idx_email_campaign_accounts_campaign
      ON email_campaign_accounts(campaign_id, sort_order);

    CREATE TABLE IF NOT EXISTS email_templates (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      subject TEXT NOT NULL,
      html_content TEXT,
      text_content TEXT,
      category TEXT DEFAULT 'cold_outreach',
      is_system INTEGER NOT NULL DEFAULT 0,
      created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  const extraEmailAlters = [
    `ALTER TABLE email_accounts ADD COLUMN daily_limit INTEGER NOT NULL DEFAULT 100`,
    `ALTER TABLE email_accounts ADD COLUMN min_delay_seconds INTEGER NOT NULL DEFAULT 60`,
    `ALTER TABLE email_campaigns ADD COLUMN send_window_start INTEGER NOT NULL DEFAULT 9`,
    `ALTER TABLE email_campaigns ADD COLUMN send_window_end INTEGER NOT NULL DEFAULT 17`,
    `ALTER TABLE email_campaigns ADD COLUMN use_prospect_timezone INTEGER NOT NULL DEFAULT 1`,
    `ALTER TABLE email_campaigns ADD COLUMN thread_followups INTEGER NOT NULL DEFAULT 1`,
    `ALTER TABLE email_campaign_leads ADD COLUMN email_account_id TEXT`,
    `ALTER TABLE email_messages ADD COLUMN bounce_type TEXT`,
    `ALTER TABLE email_messages ADD COLUMN deferred_count INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE email_messages ADD COLUMN last_deferred_at TEXT`,
    `ALTER TABLE email_replies ADD COLUMN is_auto_reply INTEGER NOT NULL DEFAULT 0`,
  ];
  for (const sql of extraEmailAlters) {
    try {
      db.exec(sql);
    } catch {
      /* column already exists */
    }
  }

  // One-time bump of existing configured mailboxes from 50 -> 100 emails/day post warm-up
  if (!metaGet.get('email_accounts_daily_limit_100_v1')?.value) {
    try {
      db.prepare(
        `UPDATE email_accounts
         SET daily_limit = 100, updated_at = datetime('now')
         WHERE daily_limit IS NULL OR daily_limit < 100`,
      ).run();
      metaSet.run('email_accounts_daily_limit_100_v1', '1');
    } catch (err) {
      console.warn('[migrate] email_accounts daily_limit 100:', err.message);
    }
  }

  // Personal Cold Calls log for Calling Work Session (separate from main leads table)
  db.exec(`
    CREATE TABLE IF NOT EXISTS cold_call_logs (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      contact_name TEXT NOT NULL,
      company TEXT,
      phone TEXT NOT NULL,
      call_date TEXT NOT NULL DEFAULT (datetime('now')),
      call_outcome TEXT NOT NULL,
      follow_up_notes TEXT,
      follow_up_date TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_cold_call_logs_user
      ON cold_call_logs(user_id, call_date DESC);
    CREATE INDEX IF NOT EXISTS idx_cold_call_logs_outcome
      ON cold_call_logs(call_outcome);
  `);

  const activityExtraAlters = [
    `ALTER TABLE lead_activities ADD COLUMN email_details_requested INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE lead_activities ADD COLUMN email_request_notes TEXT`,
    `ALTER TABLE lead_activities ADD COLUMN interested_notes TEXT`,
    `ALTER TABLE leads ADD COLUMN interested_notes TEXT`,
  ];
  for (const sql of activityExtraAlters) {
    try {
      db.exec(sql);
    } catch {
      /* column already exists */
    }
  }
}

migrate();
