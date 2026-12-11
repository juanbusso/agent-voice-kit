import Database, { type Database as DatabaseType } from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import type { ChatSummary, StoredMessage } from '../baileys/types.js';
import { CONFIG } from '../config/env.js';

export interface MessageFilter {
  chatId?: string;
  query?: string;
  limit?: number;
  offset?: number;
  beforeTimestamp?: number;
  afterTimestamp?: number;
  fromMe?: boolean;
  accountId?: string;
}

export interface DbStats {
  totalMessages: number;
  totalChats: number;
  totalContacts: number;
  dbSizeBytes: number;
  firstMessageDate?: string;
  lastMessageDate?: string;
}

export interface AccountRecord {
  id: string;
  name: string;
  phone?: string | null;
  isConnected: boolean;
  messageCount: number;
  chatCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface AntigravityLink {
  groupJid: string;
  groupName: string;
  conversationId: string;
  senderAccount: string;
  isActive: boolean;
  enableProgress: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface ChatSubscription {
  id: number;
  chatJid: string;
  chatName: string;
  conversationId: string;
  senderAccount: string;
  isActive: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface PendingReactionRecord {
  id: string;
  conversationId: string;
  targetJid: string;
  participant?: string | null;
  accountId: string;
  status: 'pending' | 'completed';
  createdAt: number;
}

export class WhatsAppDatabase {
  private db: DatabaseType;
  private dbPath: string;

  constructor(dbDir: string = CONFIG.DATA_DIR) {
    if (!fs.existsSync(dbDir)) {
      fs.mkdirSync(dbDir, { recursive: true });
    }
    this.dbPath = path.join(dbDir, 'whatsapp.sqlite');
    this.db = new Database(this.dbPath);

    // Optimize SQLite for high performance and concurrency
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('synchronous = NORMAL');
    this.db.pragma('cache_size = -64000'); // 64MB RAM cache
    this.db.pragma('mmap_size = 30000000000'); // Memory-mapped I/O
    this.db.pragma('temp_store = MEMORY');
    this.db.pragma('foreign_keys = ON');

    this.initSchema();
  }

  private initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS accounts (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        phone TEXT,
        is_connected INTEGER DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS contacts (
        id TEXT NOT NULL,
        name TEXT,
        notify TEXT,
        updated_at INTEGER NOT NULL,
        account_id TEXT DEFAULT 'default',
        PRIMARY KEY (id, account_id)
      );

      CREATE TABLE IF NOT EXISTS chats (
        id TEXT NOT NULL,
        name TEXT,
        unread_count INTEGER DEFAULT 0,
        last_message_timestamp INTEGER,
        last_message_text TEXT,
        is_group INTEGER DEFAULT 0,
        updated_at INTEGER NOT NULL,
        account_id TEXT DEFAULT 'default',
        PRIMARY KEY (id, account_id)
      );

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        remote_jid TEXT NOT NULL,
        from_me INTEGER NOT NULL,
        push_name TEXT,
        text TEXT,
        timestamp INTEGER NOT NULL,
        type TEXT NOT NULL,
        status TEXT,
        raw_json TEXT,
        account_id TEXT DEFAULT 'default'
      );

      CREATE TABLE IF NOT EXISTS antigravity_links (
        group_jid TEXT PRIMARY KEY,
        group_name TEXT,
        conversation_id TEXT NOT NULL,
        sender_account TEXT DEFAULT 'secundaria',
        is_active INTEGER DEFAULT 1,
        enable_progress INTEGER DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS chat_subscriptions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        chat_jid TEXT NOT NULL,
        chat_name TEXT,
        conversation_id TEXT NOT NULL,
        sender_account TEXT DEFAULT 'secundaria',
        is_active INTEGER DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE(chat_jid, conversation_id)
      );

      CREATE TABLE IF NOT EXISTS scheduled_messages (
        id TEXT PRIMARY KEY,
        target_jid TEXT NOT NULL,
        message_type TEXT NOT NULL,
        payload TEXT NOT NULL,
        account_id TEXT DEFAULT 'default',
        scheduled_at INTEGER NOT NULL,
        status TEXT DEFAULT 'pending',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS pending_reactions (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL,
        target_jid TEXT NOT NULL,
        participant TEXT,
        account_id TEXT DEFAULT 'secundaria',
        status TEXT DEFAULT 'pending',
        created_at INTEGER NOT NULL
      );
    `);

    // Dynamic schema migrations for existing DB instances before creating indexes
    try {
      const msgCols = this.db.prepare(`PRAGMA table_info(messages)`).all() as Array<{ name: string }>;
      if (!msgCols.some((c) => c.name === 'account_id')) {
        this.db.exec(`ALTER TABLE messages ADD COLUMN account_id TEXT DEFAULT 'default'`);
      }
    } catch {}

    try {
      const chatCols = this.db.prepare(`PRAGMA table_info(chats)`).all() as Array<{ name: string }>;
      if (!chatCols.some((c) => c.name === 'account_id')) {
        this.db.exec(`ALTER TABLE chats ADD COLUMN account_id TEXT DEFAULT 'default'`);
      }
    } catch {}

    try {
      const contactCols = this.db.prepare(`PRAGMA table_info(contacts)`).all() as Array<{ name: string }>;
      if (!contactCols.some((c) => c.name === 'account_id')) {
        this.db.exec(`ALTER TABLE contacts ADD COLUMN account_id TEXT DEFAULT 'default'`);
      }
    } catch {}

    // Migrate legacy chats and contacts schemas from PRIMARY KEY (id) to PRIMARY KEY (id, account_id)
    try {
      const chatInfo = this.db.prepare(`SELECT sql FROM sqlite_master WHERE type='table' AND name='chats'`).get() as { sql: string } | undefined;
      if (chatInfo && chatInfo.sql.includes('id TEXT PRIMARY KEY')) {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS chats_migrated (
            id TEXT NOT NULL,
            name TEXT,
            unread_count INTEGER DEFAULT 0,
            last_message_timestamp INTEGER,
            last_message_text TEXT,
            is_group INTEGER DEFAULT 0,
            updated_at INTEGER NOT NULL,
            account_id TEXT DEFAULT 'default',
            PRIMARY KEY (id, account_id)
          );
          INSERT OR REPLACE INTO chats_migrated (id, name, unread_count, last_message_timestamp, last_message_text, is_group, updated_at, account_id)
            SELECT id, name, unread_count, last_message_timestamp, last_message_text, is_group, updated_at, coalesce(account_id, 'default') FROM chats;
          DROP TABLE chats;
          ALTER TABLE chats_migrated RENAME TO chats;
        `);
      }
    } catch (e: any) {
      console.warn('[DB Migration] Error migrating chats table:', e.message);
    }

    try {
      const contactInfo = this.db.prepare(`SELECT sql FROM sqlite_master WHERE type='table' AND name='contacts'`).get() as { sql: string } | undefined;
      if (contactInfo && contactInfo.sql.includes('id TEXT PRIMARY KEY')) {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS contacts_migrated (
            id TEXT NOT NULL,
            name TEXT,
            notify TEXT,
            updated_at INTEGER NOT NULL,
            account_id TEXT DEFAULT 'default',
            PRIMARY KEY (id, account_id)
          );
          INSERT OR REPLACE INTO contacts_migrated (id, name, notify, updated_at, account_id)
            SELECT id, name, notify, updated_at, coalesce(account_id, 'default') FROM contacts;
          DROP TABLE contacts;
          ALTER TABLE contacts_migrated RENAME TO contacts;
        `);
      }
    } catch (e: any) {
      console.warn('[DB Migration] Error migrating contacts table:', e.message);
    }

    try {
      const linkCols = this.db.prepare(`PRAGMA table_info(antigravity_links)`).all() as Array<{ name: string }>;
      if (!linkCols.some((c) => c.name === 'enable_progress')) {
        this.db.exec(`ALTER TABLE antigravity_links ADD COLUMN enable_progress INTEGER DEFAULT 1`);
      }
    } catch {}

    this.db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_chats_id_account ON chats(id, account_id);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_contacts_id_account ON contacts(id, account_id);
      CREATE INDEX IF NOT EXISTS idx_messages_jid_ts ON messages(remote_jid, timestamp DESC);
      CREATE INDEX IF NOT EXISTS idx_messages_account_jid ON messages(account_id, remote_jid, timestamp DESC);
      CREATE INDEX IF NOT EXISTS idx_messages_timestamp ON messages(timestamp DESC);
      CREATE INDEX IF NOT EXISTS idx_chats_account ON chats(account_id);
      CREATE INDEX IF NOT EXISTS idx_chat_subs_jid ON chat_subscriptions(chat_jid);
      CREATE INDEX IF NOT EXISTS idx_chat_subs_conv ON chat_subscriptions(conversation_id);
      CREATE INDEX IF NOT EXISTS idx_pending_reactions_conv ON pending_reactions(conversation_id, status);
      CREATE INDEX IF NOT EXISTS idx_pending_reactions_target ON pending_reactions(target_jid, status);

      -- Full-Text Search (FTS5) for instant message searching across entire history
      CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
        id UNINDEXED,
        remote_jid UNINDEXED,
        text,
        account_id UNINDEXED
      );

      -- Triggers to keep FTS index synced
      CREATE TRIGGER IF NOT EXISTS trg_messages_ai AFTER INSERT ON messages BEGIN
        INSERT INTO messages_fts(id, remote_jid, text, account_id) VALUES (new.id, new.remote_jid, coalesce(new.text, ''), coalesce(new.account_id, 'default'));
      END;

      CREATE TRIGGER IF NOT EXISTS trg_messages_au AFTER UPDATE ON messages BEGIN
        DELETE FROM messages_fts WHERE id = old.id;
        INSERT INTO messages_fts(id, remote_jid, text, account_id) VALUES (new.id, new.remote_jid, coalesce(new.text, ''), coalesce(new.account_id, 'default'));
      END;

      CREATE TRIGGER IF NOT EXISTS trg_messages_ad AFTER DELETE ON messages BEGIN
        DELETE FROM messages_fts WHERE id = old.id;
      END;
    `);

    // Ensure default account entry exists
    try {
      const now = Date.now();
      this.db.prepare(`
        INSERT INTO accounts (id, name, phone, is_connected, created_at, updated_at)
        VALUES ('default', 'Principal', NULL, 1, ?, ?)
        ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at
      `).run(now, now);
    } catch {}
  }

  // --- Accounts Management ---

  public upsertAccount(id: string, name: string, phone?: string | null, isConnected = 1) {
    const now = Date.now();
    const stmt = this.db.prepare(`
      INSERT INTO accounts (id, name, phone, is_connected, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        phone = coalesce(excluded.phone, accounts.phone),
        is_connected = excluded.is_connected,
        updated_at = excluded.updated_at
    `);
    stmt.run(id, name, phone || null, isConnected ? 1 : 0, now, now);
  }

  public getAccounts(): AccountRecord[] {
    const stmt = this.db.prepare(`
      SELECT 
        a.id,
        a.name,
        a.phone,
        a.is_connected = 1 as isConnected,
        a.created_at as createdAt,
        a.updated_at as updatedAt,
        (SELECT count(*) FROM messages m WHERE m.account_id = a.id) as messageCount,
        (SELECT count(*) FROM chats c WHERE c.account_id = a.id) as chatCount
      FROM accounts a
      ORDER BY a.created_at ASC
    `);
    return stmt.all() as AccountRecord[];
  }

  public getAccount(id: string): AccountRecord | undefined {
    const stmt = this.db.prepare(`
      SELECT 
        a.id,
        a.name,
        a.phone,
        a.is_connected = 1 as isConnected,
        a.created_at as createdAt,
        a.updated_at as updatedAt,
        (SELECT count(*) FROM messages m WHERE m.account_id = a.id) as messageCount,
        (SELECT count(*) FROM chats c WHERE c.account_id = a.id) as chatCount
      FROM accounts a
      WHERE a.id = ?
    `);
    return stmt.get(id) as AccountRecord | undefined;
  }

  public deleteAccount(id: string) {
    if (id === 'default') {
      throw new Error('Cannot delete the default primary account');
    }
    const delMsgs = this.db.prepare(`DELETE FROM messages WHERE account_id = ?`);
    const delChats = this.db.prepare(`DELETE FROM chats WHERE account_id = ?`);
    const delContacts = this.db.prepare(`DELETE FROM contacts WHERE account_id = ?`);
    const delAccount = this.db.prepare(`DELETE FROM accounts WHERE id = ?`);

    const transaction = this.db.transaction(() => {
      delMsgs.run(id);
      delChats.run(id);
      delContacts.run(id);
      delAccount.run(id);
    });
    transaction();
  }

  // --- Contacts ---

  public upsertContact(id: string, name?: string, notify?: string, accountId = 'default') {
    const stmt = this.db.prepare(`
      INSERT INTO contacts (id, name, notify, updated_at, account_id)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(id, account_id) DO UPDATE SET
        name = coalesce(excluded.name, contacts.name),
        notify = coalesce(excluded.notify, contacts.notify),
        updated_at = excluded.updated_at
    `);
    stmt.run(id, name || null, notify || null, Date.now(), accountId);

    if (name || notify) {
      const updateChatStmt = this.db.prepare(`
        UPDATE chats SET name = ? WHERE id = ? AND (name IS NULL OR name = '' OR name = id)
      `);
      updateChatStmt.run(name || notify, id);
    }
  }

  public upsertContactsBatch(contacts: { id: string; name?: string; notify?: string }[], accountId = 'default') {
    const insert = this.db.prepare(`
      INSERT INTO contacts (id, name, notify, updated_at, account_id)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(id, account_id) DO UPDATE SET
        name = coalesce(excluded.name, contacts.name),
        notify = coalesce(excluded.notify, contacts.notify),
        updated_at = excluded.updated_at
    `);

    const transaction = this.db.transaction((items: typeof contacts) => {
      const now = Date.now();
      for (const c of items) {
        insert.run(c.id, c.name || null, c.notify || null, now, accountId);
      }
    });

    transaction(contacts);
  }

  public getContact(id: string, accountId?: string) {
    const stmt = this.db.prepare(`SELECT * FROM contacts WHERE id = ? LIMIT 1`);
    return stmt.get(id) as { id: string; name?: string; notify?: string } | undefined;
  }

  public searchContacts(query: string, limit = 20, accountId?: string) {
    const pattern = `%${query.trim()}%`;
    let querySql = `
      SELECT 
        c.id,
        coalesce(c.name, c.notify, ch.name, c.id) as displayName,
        c.name,
        c.notify,
        ch.unread_count as unreadCount,
        ch.last_message_timestamp as lastMessageTimestamp,
        ch.last_message_text as lastMessageText,
        ch.is_group = 1 as isGroup,
        c.account_id as accountId
      FROM contacts c
      LEFT JOIN chats ch ON c.id = ch.id
      WHERE (c.name LIKE ? OR c.notify LIKE ? OR c.id LIKE ? OR ch.name LIKE ?)
    `;

    const params: any[] = [pattern, pattern, pattern, pattern];
    querySql += ` ORDER BY coalesce(ch.last_message_timestamp, c.updated_at) DESC LIMIT ?`;
    params.push(limit);

    const stmt = this.db.prepare(querySql);
    return stmt.all(...params);
  }

  // --- Chats ---

  public upsertChat(chat: Partial<ChatSummary> & { id: string }, accountId = 'default') {
    const isGroup = chat.id.endsWith('@g.us') ? 1 : 0;
    const now = Date.now();

    const contact = this.getContact(chat.id, accountId);
    const friendlyName = chat.name || contact?.name || contact?.notify || chat.id.split('@')[0];

    const stmt = this.db.prepare(`
      INSERT INTO chats (id, name, unread_count, last_message_timestamp, last_message_text, is_group, updated_at, account_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id, account_id) DO UPDATE SET
        name = coalesce(excluded.name, chats.name),
        unread_count = coalesce(excluded.unread_count, chats.unread_count),
        last_message_timestamp = coalesce(excluded.last_message_timestamp, chats.last_message_timestamp),
        last_message_text = coalesce(excluded.last_message_text, chats.last_message_text),
        is_group = excluded.is_group,
        updated_at = excluded.updated_at
    `);

    stmt.run(
      chat.id,
      friendlyName || null,
      chat.unreadCount ?? null,
      chat.lastMessageTimestamp ?? null,
      chat.lastMessageText ?? null,
      isGroup,
      now,
      accountId
    );
  }

  public upsertChatsBatch(chats: (Partial<ChatSummary> & { id: string })[], accountId = 'default') {
    const insert = this.db.prepare(`
      INSERT INTO chats (id, name, unread_count, last_message_timestamp, last_message_text, is_group, updated_at, account_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id, account_id) DO UPDATE SET
        name = coalesce(excluded.name, chats.name),
        unread_count = coalesce(excluded.unread_count, chats.unread_count),
        last_message_timestamp = coalesce(excluded.last_message_timestamp, chats.last_message_timestamp),
        last_message_text = coalesce(excluded.last_message_text, chats.last_message_text),
        is_group = excluded.is_group,
        updated_at = excluded.updated_at
    `);

    const transaction = this.db.transaction((items: typeof chats) => {
      const now = Date.now();
      for (const c of items) {
        const isGroup = c.id.endsWith('@g.us') ? 1 : 0;
        insert.run(
          c.id,
          c.name || null,
          c.unreadCount ?? 0,
          c.lastMessageTimestamp ?? null,
          c.lastMessageText ?? null,
          isGroup,
          now,
          accountId
        );
      }
    });

    transaction(chats);
  }

  public getChats(limit = 50, offset = 0, accountId?: string): ChatSummary[] {
    let sql = `
      SELECT 
        id,
        name,
        unread_count as unreadCount,
        last_message_timestamp as lastMessageTimestamp,
        last_message_text as lastMessageText,
        is_group = 1 as isGroup,
        account_id as accountId
      FROM chats
    `;
    const params: any[] = [];
    if (accountId && accountId !== 'all') {
      sql += ` WHERE account_id = ?`;
      params.push(accountId);
    }
    sql += ` ORDER BY coalesce(last_message_timestamp, updated_at) DESC LIMIT ? OFFSET ?`;
    params.push(limit, offset);

    const stmt = this.db.prepare(sql);
    return stmt.all(...params) as ChatSummary[];
  }

  public getChatById(id: string, accountId = 'default'): ChatSummary | undefined {
    const stmt = this.db.prepare(`
      SELECT 
        id,
        name,
        unread_count as unreadCount,
        last_message_timestamp as lastMessageTimestamp,
        last_message_text as lastMessageText,
        is_group = 1 as isGroup,
        account_id as accountId
      FROM chats
      WHERE id = ? AND account_id = ?
      LIMIT 1
    `);
    return stmt.get(id, accountId) as ChatSummary | undefined;
  }

  public findMatchingLidChat(originalJid: string, accountId = 'default'): string | null {
    try {
      const contact = this.getContact(originalJid, accountId);
      const names: string[] = [];
      if (contact?.name) names.push(contact.name);
      if (contact?.notify && !names.includes(contact.notify)) names.push(contact.notify);

      if (names.length === 0) return null;

      const placeholders = names.map(() => '?').join(',');
      const row = this.db.prepare(`
        SELECT c.id, ch.last_message_timestamp as ts
        FROM contacts c
        LEFT JOIN chats ch ON ch.id = c.id AND ch.account_id = c.account_id
        WHERE c.account_id = ?
          AND c.id LIKE '%@lid'
          AND c.id != ?
          AND (c.name IN (${placeholders}) OR c.notify IN (${placeholders}))
        ORDER BY ch.last_message_timestamp DESC
        LIMIT 1
      `).get(accountId, originalJid, ...names, ...names) as { id: string; ts?: number } | undefined;

      if (row && row.id) {
        const origChat = this.getChatById(originalJid, accountId);
        const origTs = origChat?.lastMessageTimestamp || 0;
        const lidTs = row.ts || 0;
        if (lidTs >= origTs || lidTs > 0) {
          return row.id;
        }
      }
    } catch {
      // ignore
    }
    return null;
  }

  public getGroups(limit = 300, offset = 0, accountId?: string, search?: string): ChatSummary[] {
    let sql = `
      SELECT 
        id,
        name,
        unread_count as unreadCount,
        last_message_timestamp as lastMessageTimestamp,
        last_message_text as lastMessageText,
        is_group as isGroup,
        account_id as accountId
      FROM chats
      WHERE (is_group = 1 OR id LIKE '%@g.us') AND id NOT LIKE '%@newsletter'
    `;
    const params: any[] = [];
    if (accountId && accountId !== 'all') {
      sql += ` AND account_id = ?`;
      params.push(accountId);
    }
    if (search && search.trim()) {
      sql += ` AND (name LIKE ? OR id LIKE ?)`;
      params.push(`%${search.trim()}%`, `%${search.trim()}%`);
    }
    sql += ` ORDER BY coalesce(last_message_timestamp, updated_at) DESC LIMIT ? OFFSET ?`;
    params.push(limit, offset);

    const stmt = this.db.prepare(sql);
    return stmt.all(...params) as ChatSummary[];
  }

  public getUnreadSummary(accountId?: string) {
    let sql = `
      SELECT 
        c.id,
        c.name,
        c.unread_count as unreadCount,
        c.last_message_timestamp as lastMessageTimestamp,
        c.last_message_text as lastMessageText,
        c.is_group = 1 as isGroup,
        c.account_id as accountId
      FROM chats c
      WHERE c.unread_count > 0
    `;
    const params: any[] = [];
    if (accountId && accountId !== 'all') {
      sql += ` AND c.account_id = ?`;
      params.push(accountId);
    }
    sql += ` ORDER BY c.last_message_timestamp DESC`;

    const stmt = this.db.prepare(sql);
    return stmt.all(...params);
  }

  // --- Messages ---

  public addMessage(msg: StoredMessage, rawJson?: any, accountId = 'default') {
    const stmt = this.db.prepare(`
      INSERT INTO messages (id, remote_jid, from_me, push_name, text, timestamp, type, status, raw_json, account_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        text = coalesce(excluded.text, messages.text),
        status = coalesce(excluded.status, messages.status),
        raw_json = coalesce(excluded.raw_json, messages.raw_json),
        account_id = coalesce(excluded.account_id, messages.account_id)
    `);

    stmt.run(
      msg.id,
      msg.remoteJid,
      msg.fromMe ? 1 : 0,
      msg.pushName || null,
      msg.text || null,
      msg.timestamp,
      msg.type,
      msg.status || null,
      rawJson ? JSON.stringify(rawJson) : null,
      accountId
    );

    // If LID message has a pushName from contact, auto-link to contacts
    if (msg.remoteJid.endsWith('@lid') && msg.pushName && !msg.fromMe) {
      this.upsertContact(msg.remoteJid, msg.pushName, msg.pushName, accountId);
    }

    // Update chat last message
    this.upsertChat(
      {
        id: msg.remoteJid,
        lastMessageText: msg.text || `[${msg.type}]`,
        lastMessageTimestamp: msg.timestamp,
      },
      accountId
    );
  }

  public updateMessageStatus(id: string, status: string): void {
    const stmt = this.db.prepare(`
      UPDATE messages SET status = ? WHERE id = ?
    `);
    stmt.run(status, id);
  }

  public addMessagesBatch(messages: { msg: StoredMessage; rawJson?: any }[], accountId = 'default') {
    const insertMsg = this.db.prepare(`
      INSERT INTO messages (id, remote_jid, from_me, push_name, text, timestamp, type, status, raw_json, account_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        text = coalesce(excluded.text, messages.text),
        status = coalesce(excluded.status, messages.status),
        raw_json = coalesce(excluded.raw_json, messages.raw_json),
        account_id = coalesce(excluded.account_id, messages.account_id)
    `);

    const updateChat = this.db.prepare(`
      INSERT INTO chats (id, name, unread_count, last_message_timestamp, last_message_text, is_group, updated_at, account_id)
      VALUES (?, ?, 0, ?, ?, ?, ?, ?)
      ON CONFLICT(id, account_id) DO UPDATE SET
        last_message_timestamp = max(coalesce(chats.last_message_timestamp, 0), excluded.last_message_timestamp),
        last_message_text = CASE 
          WHEN excluded.last_message_timestamp >= coalesce(chats.last_message_timestamp, 0) THEN excluded.last_message_text 
          ELSE chats.last_message_text 
        END,
        updated_at = excluded.updated_at
    `);

    const transaction = this.db.transaction((items: typeof messages) => {
      const now = Date.now();
      for (const item of items) {
        const { msg, rawJson } = item;
        insertMsg.run(
          msg.id,
          msg.remoteJid,
          msg.fromMe ? 1 : 0,
          msg.pushName || null,
          msg.text || null,
          msg.timestamp,
          msg.type,
          msg.status || null,
          rawJson ? JSON.stringify(rawJson) : null,
          accountId
        );

        if (msg.remoteJid.endsWith('@lid') && msg.pushName && !msg.fromMe) {
          this.upsertContact(msg.remoteJid, msg.pushName, msg.pushName, accountId);
        }

        const isGroup = msg.remoteJid.endsWith('@g.us') ? 1 : 0;
        updateChat.run(
          msg.remoteJid,
          msg.pushName || null,
          msg.timestamp,
          msg.text || `[${msg.type}]`,
          isGroup,
          now,
          accountId
        );
      }
    });

    transaction(messages);
  }

  public importMessagesDeduplicated(messages: StoredMessage[], accountId = 'default'): { total: number; inserted: number; skipped: number } {
    if (!messages || messages.length === 0) return { total: 0, inserted: 0, skipped: 0 };

    const targetJid = messages[0].remoteJid;

    // Resolve any related JIDs (e.g. LID and s.whatsapp.net for the same contact)
    let relatedJids = [targetJid];
    const contact = this.getContact(targetJid, accountId);
    if (contact && (contact.name || contact.notify)) {
      const nameToSearch = contact.name || contact.notify;
      const matching = this.db.prepare(`
        SELECT id FROM contacts WHERE (name = ? OR notify = ?)
      `).all(nameToSearch, nameToSearch) as { id: string }[];
      relatedJids = Array.from(new Set([targetJid, ...matching.map(m => m.id)]));
    }

    const placeholders = relatedJids.map(() => '?').join(',');

    // Preload existing messages for this chat and its related JIDs
    const existingRows = this.db.prepare(`
      SELECT id, timestamp, text FROM messages WHERE remote_jid IN (${placeholders}) AND account_id = ?
    `).all(...relatedJids, accountId) as { id: string; timestamp: number; text: string }[];

    const existingIds = new Set(existingRows.map(r => r.id));
    const liveTextCounts = new Map<string, number>();

    const normalize = (s: string) => (s || '').toLowerCase().replace(/[\s\r\n]+/g, ' ').trim();

    for (const r of existingRows) {
      if (!r.id.startsWith('import_')) {
        // This is a live message captured by Baileys
        const bucket = Math.floor(r.timestamp / 60000);
        const clean = normalize(r.text);
        if (clean && clean !== '<multimedia omitido>') {
          const key = `${bucket}|${clean}`;
          liveTextCounts.set(key, (liveTextCounts.get(key) || 0) + 1);
        }
      }
    }

    const isLiveDuplicate = (ts: number, txt: string): boolean => {
      const clean = normalize(txt);
      if (!clean || clean === '<multimedia omitido>') return false;

      const bucket = Math.floor(ts / 60000);
      for (let b = bucket - 2; b <= bucket + 2; b++) {
        const key = `${b}|${clean}`;
        const count = liveTextCounts.get(key) || 0;
        if (count > 0) {
          liveTextCounts.set(key, count - 1);
          return true;
        }
      }
      return false;
    };

    const insertMsg = this.db.prepare(`
      INSERT INTO messages (id, remote_jid, from_me, push_name, text, timestamp, type, status, raw_json, account_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
      ON CONFLICT(id) DO NOTHING
    `);

    const updateChat = this.db.prepare(`
      INSERT INTO chats (id, name, unread_count, last_message_timestamp, last_message_text, is_group, updated_at, account_id)
      VALUES (?, ?, 0, ?, ?, ?, ?, ?)
      ON CONFLICT(id, account_id) DO UPDATE SET
        last_message_timestamp = max(coalesce(chats.last_message_timestamp, 0), excluded.last_message_timestamp),
        last_message_text = CASE 
          WHEN excluded.last_message_timestamp >= coalesce(chats.last_message_timestamp, 0) THEN excluded.last_message_text 
          ELSE chats.last_message_text 
        END,
        updated_at = excluded.updated_at
    `);

    let inserted = 0;
    let skipped = 0;

    const transaction = this.db.transaction((items: StoredMessage[]) => {
      const now = Date.now();
      for (const msg of items) {
        if (existingIds.has(msg.id)) {
          skipped++;
          continue;
        }

        if (isLiveDuplicate(msg.timestamp, msg.text || '')) {
          skipped++;
          continue;
        }

        const res = insertMsg.run(
          msg.id,
          msg.remoteJid,
          msg.fromMe ? 1 : 0,
          msg.pushName || null,
          msg.text || null,
          msg.timestamp,
          msg.type,
          msg.status || 'IMPORTED',
          accountId
        );

        if (res.changes > 0) {
          inserted++;
          existingIds.add(msg.id);

          const isGroup = msg.remoteJid.endsWith('@g.us') ? 1 : 0;
          updateChat.run(
            msg.remoteJid,
            msg.pushName || null,
            msg.timestamp,
            msg.text || `[${msg.type}]`,
            isGroup,
            now,
            accountId
          );
        } else {
          skipped++;
        }
      }
    });

    transaction(messages);
    return { total: messages.length, inserted, skipped };
  }

  public getMessages(remoteJid: string | string[], limit = 50, offset = 0, accountId?: string): StoredMessage[] {
    let relatedJids: string[] = [];

    if (Array.isArray(remoteJid)) {
      relatedJids = remoteJid;
    } else {
      relatedJids = [remoteJid];
      // LID unifications
      if (remoteJid.endsWith('@lid')) {
        const contact = this.getContact(remoteJid, accountId);
        if (contact && (contact.name || contact.notify)) {
          const nameToSearch = contact.name || contact.notify;
          const matchingLids = this.db.prepare(`
            SELECT id FROM contacts WHERE (name = ? OR notify = ?)
          `).all(nameToSearch, nameToSearch) as { id: string }[];
          relatedJids = Array.from(new Set([remoteJid, ...matchingLids.map(m => m.id)]));
        }
      } else if (remoteJid.endsWith('@s.whatsapp.net')) {
        const contact = this.getContact(remoteJid, accountId);
        if (contact && (contact.name || contact.notify)) {
          const nameToSearch = contact.name || contact.notify;
          const matching = this.db.prepare(`
            SELECT id FROM contacts WHERE (name = ? OR notify = ?)
          `).all(nameToSearch, nameToSearch) as { id: string }[];
          relatedJids = Array.from(new Set([remoteJid, ...matching.map(m => m.id)]));
        }
      }
    }

    const placeholders = relatedJids.map(() => '?').join(',');
    let sql = `
      SELECT id, remote_jid as remoteJid, from_me = 1 as fromMe, push_name as pushName, text, timestamp, type, status, account_id as accountId
      FROM messages
      WHERE remote_jid IN (${placeholders})
    `;
    const params: any[] = [...relatedJids];

    if (accountId && accountId !== 'all') {
      sql += ` AND account_id = ?`;
      params.push(accountId);
    }

    sql += ` ORDER BY timestamp DESC LIMIT ? OFFSET ?`;
    params.push(limit, offset);

    const stmt = this.db.prepare(sql);
    const rows = stmt.all(...params) as StoredMessage[];
    return rows.reverse();
  }

  public getMessageById(id: string): (StoredMessage & { rawJson?: any }) | undefined {
    const stmt = this.db.prepare(`
      SELECT id, remote_jid as remoteJid, from_me = 1 as fromMe, push_name as pushName, text, timestamp, type, status, raw_json as rawJsonStr, account_id as accountId
      FROM messages
      WHERE id = ?
    `);
    const row = stmt.get(id) as any;
    if (!row) return undefined;
    return {
      id: row.id,
      remoteJid: row.remoteJid,
      fromMe: row.fromMe,
      pushName: row.pushName,
      text: row.text,
      timestamp: row.timestamp,
      type: row.type,
      status: row.status,
      accountId: row.accountId,
      rawJson: row.rawJsonStr ? JSON.parse(row.rawJsonStr) : undefined,
    };
  }

  public updateMessageText(id: string, text: string) {
    const stmt = this.db.prepare(`
      UPDATE messages SET text = ? WHERE id = ?
    `);
    stmt.run(text, id);
  }

  // --- Search (FTS5 + Filters) ---

  public searchMessages(filter: MessageFilter) {
    const limit = Math.min(filter.limit || 30, 100);
    const offset = filter.offset || 0;

    if (filter.query && filter.query.trim()) {
      const sanitized = filter.query
        .replace(/["*]/g, '')
        .trim()
        .split(/\s+/)
        .map((term) => `"${term}"*`)
        .join(' AND ');

      let countSql = `
        SELECT count(*) as count
        FROM messages_fts fts
        JOIN messages m ON fts.id = m.id
        WHERE messages_fts MATCH ?
      `;
      let searchSql = `
        SELECT 
          m.id,
          m.remote_jid as remoteJid,
          m.from_me = 1 as fromMe,
          m.push_name as pushName,
          m.text,
          m.timestamp,
          m.type,
          m.status,
          m.account_id as accountId,
          snippet(messages_fts, 2, '<b>', '</b>', '...', 15) as snippet
        FROM messages_fts fts
        JOIN messages m ON fts.id = m.id
        WHERE messages_fts MATCH ?
      `;

      const params: any[] = [sanitized];

      if (filter.chatId) {
        countSql += ` AND m.remote_jid = ?`;
        searchSql += ` AND m.remote_jid = ?`;
        params.push(filter.chatId);
      }

      if (filter.accountId && filter.accountId !== 'all') {
        countSql += ` AND m.account_id = ?`;
        searchSql += ` AND m.account_id = ?`;
        params.push(filter.accountId);
      }

      if (filter.fromMe !== undefined) {
        countSql += ` AND m.from_me = ?`;
        searchSql += ` AND m.from_me = ?`;
        params.push(filter.fromMe ? 1 : 0);
      }

      searchSql += ` ORDER BY m.timestamp DESC LIMIT ? OFFSET ?`;
      const searchParams = [...params, limit, offset];

      const countStmt = this.db.prepare(countSql);
      const total = (countStmt.get(...params) as { count: number }).count;

      const searchStmt = this.db.prepare(searchSql);
      const messages = searchStmt.all(...searchParams);

      return { total, messages, limit, offset };
    }

    // Standard filter without full text search
    let baseSql = `FROM messages m WHERE 1=1`;
    const params: any[] = [];

    if (filter.chatId) {
      baseSql += ` AND m.remote_jid = ?`;
      params.push(filter.chatId);
    }

    if (filter.accountId && filter.accountId !== 'all') {
      baseSql += ` AND m.account_id = ?`;
      params.push(filter.accountId);
    }

    if (filter.fromMe !== undefined) {
      baseSql += ` AND m.from_me = ?`;
      params.push(filter.fromMe ? 1 : 0);
    }

    if (filter.beforeTimestamp) {
      baseSql += ` AND m.timestamp < ?`;
      params.push(filter.beforeTimestamp);
    }

    if (filter.afterTimestamp) {
      baseSql += ` AND m.timestamp > ?`;
      params.push(filter.afterTimestamp);
    }

    const countStmt = this.db.prepare(`SELECT count(*) as count ${baseSql}`);
    const total = (countStmt.get(...params) as { count: number }).count;

    const selectSql = `
      SELECT m.id, m.remote_jid as remoteJid, m.from_me = 1 as fromMe, m.push_name as pushName, m.text, m.timestamp, m.type, m.status, m.account_id as accountId
      ${baseSql}
      ORDER BY m.timestamp DESC
      LIMIT ? OFFSET ?
    `;

    const selectStmt = this.db.prepare(selectSql);
    const messages = selectStmt.all(...params, limit, offset);

    return { total, messages, limit, offset };
  }

  // --- Shared Links & Media ---

  public getSharedLinks(chatId?: string, limit = 50, accountId?: string) {
    let sql = `
      SELECT m.id, m.remote_jid as remoteJid, m.text, m.timestamp, m.from_me = 1 as fromMe, m.push_name as pushName, m.account_id as accountId
      FROM messages m
      WHERE (m.text LIKE '%http://%' OR m.text LIKE '%https://%')
    `;
    const params: any[] = [];
    if (chatId) {
      sql += ` AND m.remote_jid = ?`;
      params.push(chatId);
    }
    if (accountId && accountId !== 'all') {
      sql += ` AND m.account_id = ?`;
      params.push(accountId);
    }
    sql += ` ORDER BY m.timestamp DESC LIMIT ?`;
    params.push(limit);

    const stmt = this.db.prepare(sql);
    return stmt.all(...params);
  }

  public getSharedMedia(chatId?: string, limit = 50, accountId?: string) {
    let sql = `
      SELECT m.id, m.remote_jid as remoteJid, m.type, m.text as caption, m.timestamp, m.from_me = 1 as fromMe, m.push_name as pushName, m.account_id as accountId
      FROM messages m
      WHERE m.type IN ('imageMessage', 'videoMessage', 'documentMessage', 'audioMessage')
    `;
    const params: any[] = [];
    if (chatId) {
      sql += ` AND m.remote_jid = ?`;
      params.push(chatId);
    }
    if (accountId && accountId !== 'all') {
      sql += ` AND m.account_id = ?`;
      params.push(accountId);
    }
    sql += ` ORDER BY m.timestamp DESC LIMIT ?`;
    params.push(limit);

    const stmt = this.db.prepare(sql);
    return stmt.all(...params);
  }

  // --- Stats ---

  public getStats(accountId?: string): DbStats {
    let msgCountSql = `SELECT count(*) as count FROM messages`;
    let chatCountSql = `SELECT count(*) as count FROM chats`;
    let contactCountSql = `SELECT count(*) as count FROM contacts`;
    let dateRangeSql = `SELECT min(timestamp) as minTs, max(timestamp) as maxTs FROM messages`;

    const params: any[] = [];
    if (accountId && accountId !== 'all') {
      msgCountSql += ` WHERE account_id = ?`;
      chatCountSql += ` WHERE account_id = ?`;
      contactCountSql += ` WHERE account_id = ?`;
      dateRangeSql += ` WHERE account_id = ?`;
      params.push(accountId);
    }

    const totalMessages = (this.db.prepare(msgCountSql).get(...params) as { count: number }).count;
    const totalChats = (this.db.prepare(chatCountSql).get(...params) as { count: number }).count;
    const totalContacts = (this.db.prepare(contactCountSql).get(...params) as { count: number }).count;

    const dates = this.db.prepare(dateRangeSql).get(...params) as { minTs?: number; maxTs?: number };

    let dbSizeBytes = 0;
    try {
      if (fs.existsSync(this.dbPath)) {
        dbSizeBytes = fs.statSync(this.dbPath).size;
      }
    } catch {}

    return {
      totalMessages,
      totalChats,
      totalContacts,
      dbSizeBytes,
      firstMessageDate: dates?.minTs ? new Date(dates.minTs).toISOString() : undefined,
      lastMessageDate: dates?.maxTs ? new Date(dates.maxTs).toISOString() : undefined,
    };
  }

  // --- Antigravity ↔ WhatsApp Group Links ---

  public getAntigravityLinks(): AntigravityLink[] {
    const rows = this.db.prepare(`SELECT * FROM antigravity_links ORDER BY updated_at DESC`).all() as any[];
    return rows.map((r) => ({
      groupJid: r.group_jid,
      groupName: r.group_name || r.group_jid,
      conversationId: r.conversation_id,
      senderAccount: r.sender_account || 'secundaria',
      isActive: Boolean(r.is_active),
      enableProgress: r.enable_progress === undefined || r.enable_progress === null ? true : Boolean(r.enable_progress),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  public getAntigravityLink(groupJid: string): AntigravityLink | null {
    const r = this.db.prepare(`SELECT * FROM antigravity_links WHERE group_jid = ?`).get(groupJid) as any;
    if (!r) return null;
    return {
      groupJid: r.group_jid,
      groupName: r.group_name || r.group_jid,
      conversationId: r.conversation_id,
      senderAccount: r.sender_account || 'secundaria',
      isActive: Boolean(r.is_active),
      enableProgress: r.enable_progress === undefined || r.enable_progress === null ? true : Boolean(r.enable_progress),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  public getLinksByConversationId(conversationId: string): Array<{
    targetJid: string;
    targetName: string;
    senderAccount: string;
    enableProgress: boolean;
    source: 'link' | 'subscription';
  }> {
    const results: Array<{
      targetJid: string;
      targetName: string;
      senderAccount: string;
      enableProgress: boolean;
      source: 'link' | 'subscription';
    }> = [];

    const linkRows = this.db
      .prepare(`SELECT * FROM antigravity_links WHERE conversation_id = ? AND is_active = 1`)
      .all(conversationId) as any[];

    for (const r of linkRows) {
      results.push({
        targetJid: r.group_jid,
        targetName: r.group_name || r.group_jid,
        senderAccount: r.sender_account || 'secundaria',
        enableProgress: r.enable_progress === undefined || r.enable_progress === null ? true : Boolean(r.enable_progress),
        source: 'link',
      });
    }

    return results;
  }

  public saveAntigravityLink(link: {
    groupJid: string;
    groupName?: string;
    conversationId: string;
    senderAccount?: string;
    isActive?: boolean;
    enableProgress?: boolean;
  }): void {
    const now = Date.now();
    const isActiveInt = link.isActive !== false ? 1 : 0;
    const enableProgressInt = link.enableProgress !== false ? 1 : 0;
    const senderAccount = link.senderAccount || 'secundaria';

    this.db
      .prepare(
        `INSERT INTO antigravity_links (group_jid, group_name, conversation_id, sender_account, is_active, enable_progress, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(group_jid) DO UPDATE SET
           group_name = excluded.group_name,
           conversation_id = excluded.conversation_id,
           sender_account = excluded.sender_account,
           is_active = excluded.is_active,
           enable_progress = excluded.enable_progress,
           updated_at = excluded.updated_at`
      )
      .run(
        link.groupJid,
        link.groupName || link.groupJid,
        link.conversationId,
        senderAccount,
        isActiveInt,
        enableProgressInt,
        now,
        now
      );
  }

  public toggleAntigravityLinkProgress(groupJid: string, enableProgress: boolean): void {
    this.db
      .prepare(`UPDATE antigravity_links SET enable_progress = ?, updated_at = ? WHERE group_jid = ?`)
      .run(enableProgress ? 1 : 0, Date.now(), groupJid);
  }

  public deleteAntigravityLink(groupJid: string): void {
    this.db.prepare(`DELETE FROM antigravity_links WHERE group_jid = ?`).run(groupJid);
  }

  // --- Chat Subscriptions (Event notifications for Antigravity) ---

  public getSubscriptions(chatJid?: string): ChatSubscription[] {
    let sql = `SELECT * FROM chat_subscriptions`;
    const params: any[] = [];
    if (chatJid) {
      sql += ` WHERE chat_jid = ?`;
      params.push(chatJid);
    }
    sql += ` ORDER BY updated_at DESC`;
    const rows = this.db.prepare(sql).all(...params) as any[];
    return rows.map((r) => ({
      id: r.id,
      chatJid: r.chat_jid,
      chatName: r.chat_name || r.chat_jid,
      conversationId: r.conversation_id,
      senderAccount: r.sender_account || 'secundaria',
      isActive: Boolean(r.is_active),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  public getSubscriptionById(id: number): ChatSubscription | null {
    const r = this.db.prepare(`SELECT * FROM chat_subscriptions WHERE id = ?`).get(id) as any;
    if (!r) return null;
    return {
      id: r.id,
      chatJid: r.chat_jid,
      chatName: r.chat_name || r.chat_jid,
      conversationId: r.conversation_id,
      senderAccount: r.sender_account || 'secundaria',
      isActive: Boolean(r.is_active),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  public saveSubscription(sub: {
    chatJid: string;
    chatName?: string;
    conversationId: string;
    senderAccount?: string;
    isActive?: boolean;
  }): { id: number; created: boolean } {
    const now = Date.now();
    const isActiveInt = sub.isActive !== false ? 1 : 0;
    const senderAccount = sub.senderAccount || 'secundaria';

    const info = this.db
      .prepare(
        `INSERT INTO chat_subscriptions (chat_jid, chat_name, conversation_id, sender_account, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(chat_jid, conversation_id) DO UPDATE SET
           chat_name = coalesce(excluded.chat_name, chat_subscriptions.chat_name),
           sender_account = excluded.sender_account,
           is_active = excluded.is_active,
           updated_at = excluded.updated_at`
      )
      .run(
        sub.chatJid,
        sub.chatName || sub.chatJid,
        sub.conversationId,
        senderAccount,
        isActiveInt,
        now,
        now
      );

    return { id: Number(info.lastInsertRowid), created: info.changes > 0 };
  }

  public deleteSubscription(chatJid: string, conversationId?: string): void {
    if (conversationId) {
      this.db.prepare(`DELETE FROM chat_subscriptions WHERE chat_jid = ? AND conversation_id = ?`).run(chatJid, conversationId);
    } else {
      this.db.prepare(`DELETE FROM chat_subscriptions WHERE chat_jid = ?`).run(chatJid);
    }
  }

  public deleteSubscriptionById(id: number): void {
    this.db.prepare(`DELETE FROM chat_subscriptions WHERE id = ?`).run(id);
  }

  public toggleSubscription(id: number, isActive: boolean): void {
    this.db.prepare(`UPDATE chat_subscriptions SET is_active = ?, updated_at = ? WHERE id = ?`).run(
      isActive ? 1 : 0,
      Date.now(),
      id
    );
  }

  // --- Rich Recent Conversations & Chat Actions ---

  public getRecentConversations(hours = 24, limit = 20, accountId?: string) {
    const sinceTimestamp = Date.now() - hours * 60 * 60 * 1000;
    let sql = `
      SELECT 
        c.id,
        c.name,
        c.unread_count as unreadCount,
        c.last_message_timestamp as lastMessageTimestamp,
        c.last_message_text as lastMessageText,
        c.is_group = 1 as isGroup,
        c.account_id as accountId
      FROM chats c
      WHERE c.last_message_timestamp >= ?
    `;
    const params: any[] = [sinceTimestamp];
    if (accountId && accountId !== 'all') {
      sql += ` AND c.account_id = ?`;
      params.push(accountId);
    }
    sql += ` ORDER BY c.last_message_timestamp DESC LIMIT ?`;
    params.push(limit);

    const chats = this.db.prepare(sql).all(...params) as any[];

    // For each chat, attach the last 3 messages for rich context
    const msgStmt = this.db.prepare(`
      SELECT id, from_me = 1 as fromMe, push_name as pushName, text, timestamp, type
      FROM messages
      WHERE remote_jid = ? AND account_id = ?
      ORDER BY timestamp DESC
      LIMIT 3
    `);

    return chats.map((chat) => {
      const recentMessages = msgStmt.all(chat.id, chat.accountId).reverse();
      return {
        ...chat,
        recentMessages,
      };
    });
  }

  public markChatAsRead(chatId: string, accountId = 'default'): void {
    this.db.prepare(`UPDATE chats SET unread_count = 0, updated_at = ? WHERE id = ? AND account_id = ?`).run(
      Date.now(),
      chatId,
      accountId
    );
  }

  public addScheduledMessage(msg: { id: string, targetJid: string, messageType: string, payload: string, accountId: string, scheduledAt: number }): void {
    const stmt = this.db.prepare(`
      INSERT INTO scheduled_messages (id, target_jid, message_type, payload, account_id, scheduled_at, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)
    `);
    const now = Date.now();
    stmt.run(msg.id, msg.targetJid, msg.messageType, msg.payload, msg.accountId, msg.scheduledAt, now, now);
  }

  public getPendingScheduledMessages(): any[] {
    const stmt = this.db.prepare(`
      SELECT * FROM scheduled_messages 
      WHERE status = 'pending' AND scheduled_at <= ?
    `);
    return stmt.all(Date.now());
  }

  public updateScheduledMessageStatus(id: string, status: string): void {
    const stmt = this.db.prepare(`
      UPDATE scheduled_messages SET status = ?, updated_at = ? WHERE id = ?
    `);
    stmt.run(status, Date.now(), id);
  }

  public getAllScheduledMessages(status?: string, limit = 50): any[] {
    if (status && status !== 'all') {
      const stmt = this.db.prepare(`
        SELECT * FROM scheduled_messages 
        WHERE status = ? 
        ORDER BY scheduled_at ASC 
        LIMIT ?
      `);
      return stmt.all(status, limit);
    }
    const stmt = this.db.prepare(`
      SELECT * FROM scheduled_messages 
      ORDER BY scheduled_at DESC 
      LIMIT ?
    `);
    return stmt.all(limit);
  }

  public getScheduledMessageById(id: string): any {
    const stmt = this.db.prepare(`
      SELECT * FROM scheduled_messages WHERE id = ?
    `);
    return stmt.get(id);
  }

  public cancelScheduledMessage(id: string): boolean {
    const stmt = this.db.prepare(`
      UPDATE scheduled_messages 
      SET status = 'cancelled', updated_at = ? 
      WHERE id = ? AND status = 'pending'
    `);
    const res = stmt.run(Date.now(), id);
    return res.changes > 0;
  }

  public deleteScheduledMessage(id: string): boolean {
    const stmt = this.db.prepare(`
      DELETE FROM scheduled_messages WHERE id = ?
    `);
    const res = stmt.run(id);
    return res.changes > 0;
  }

  // --- Pending Message Reactions ---

  public savePendingReaction(reaction: {
    messageId: string;
    conversationId: string;
    targetJid: string;
    participant?: string;
    accountId?: string;
  }): void {
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO pending_reactions (id, conversation_id, target_jid, participant, account_id, status, created_at)
      VALUES (?, ?, ?, ?, ?, 'pending', ?)
    `);
    stmt.run(
      reaction.messageId,
      reaction.conversationId,
      reaction.targetJid,
      reaction.participant || null,
      reaction.accountId || 'secundaria',
      Date.now()
    );
  }

  public getPendingReactions(filter: { conversationId?: string; targetJid?: string }): PendingReactionRecord[] {
    if (filter.conversationId) {
      const stmt = this.db.prepare(`
        SELECT id, conversation_id as conversationId, target_jid as targetJid, participant, account_id as accountId, status, created_at as createdAt
        FROM pending_reactions
        WHERE conversation_id = ? AND status = 'pending'
        ORDER BY created_at ASC
      `);
      return stmt.all(filter.conversationId) as PendingReactionRecord[];
    }
    if (filter.targetJid) {
      const stmt = this.db.prepare(`
        SELECT id, conversation_id as conversationId, target_jid as targetJid, participant, account_id as accountId, status, created_at as createdAt
        FROM pending_reactions
        WHERE target_jid = ? AND status = 'pending'
        ORDER BY created_at ASC
      `);
      return stmt.all(filter.targetJid) as PendingReactionRecord[];
    }
    return [];
  }

  public markPendingReactionCompleted(messageId: string): void {
    const stmt = this.db.prepare(`
      UPDATE pending_reactions SET status = 'completed' WHERE id = ?
    `);
    stmt.run(messageId);
  }

  public deleteStalePendingReactions(cutoffTimestamp: number): void {
    const stmt = this.db.prepare(`
      DELETE FROM pending_reactions WHERE created_at < ?
    `);
    stmt.run(cutoffTimestamp);
  }

  public optimize(): void {
    try {
      this.db.pragma('optimize');
      this.db.pragma('wal_checkpoint(TRUNCATE)');
    } catch {}
  }

  public close() {
    this.optimize();
    this.db.close();
  }
}

export const db = new WhatsAppDatabase();
