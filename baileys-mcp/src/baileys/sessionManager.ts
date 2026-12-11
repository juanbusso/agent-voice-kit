import fs from 'node:fs';
import path from 'node:path';
import { BaileysClient, whatsappClient } from './client.js';
import { db } from '../db/database.js';
import { CONFIG } from '../config/env.js';

export class SessionManager {
  private sessions = new Map<string, BaileysClient>();

  constructor() {
    BaileysClient.sessionManager = this;
    // Register the primary default session
    this.sessions.set('default', whatsappClient);
  }

  public getSession(sessionId?: string): BaileysClient {
    const id = sessionId && sessionId.trim() ? sessionId.trim() : 'default';
    const client = this.sessions.get(id);
    if (!client) {
      // If default requested or if session not found, fallback or throw
      if (id === 'default') {
        return whatsappClient;
      }
      throw new Error(`WhatsApp session "${id}" not found. Available sessions: ${Array.from(this.sessions.keys()).join(', ')}`);
    }
    return client;
  }

  public getAllSessions(): BaileysClient[] {
    return Array.from(this.sessions.values());
  }

  public async createSession(sessionId: string, name?: string): Promise<BaileysClient> {
    const cleanId = sessionId.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_');
    if (!cleanId) {
      throw new Error('Session ID cannot be empty');
    }

    if (this.sessions.has(cleanId)) {
      const existing = this.sessions.get(cleanId)!;
      if (!existing.getStatus().isConnected) {
        existing.start();
      }
      return existing;
    }

    const sessionName = name?.trim() || cleanId;
    const client = new BaileysClient(cleanId, sessionName);
    this.sessions.set(cleanId, client);

    db.upsertAccount(cleanId, sessionName, null, 0);

    // Start connection / QR generation in background
    client.start().catch((err) => {
      console.error(`[SessionManager] Error starting session ${cleanId}:`, err);
    });

    return client;
  }

  public async deleteSession(sessionId: string): Promise<void> {
    const id = sessionId.trim();
    if (id === 'default') {
      throw new Error('Cannot delete the primary default WhatsApp session');
    }

    const client = this.sessions.get(id);
    if (client) {
      await client.logout();
      this.sessions.delete(id);
    }

    // Delete auth files
    const sessionDir = path.join(CONFIG.AUTH_DIR, id);
    if (fs.existsSync(sessionDir)) {
      fs.rmSync(sessionDir, { recursive: true, force: true });
    }

    // Remove from DB
    db.deleteAccount(id);
  }

  public async restartSession(sessionId?: string): Promise<void> {
    const client = this.getSession(sessionId);
    await client.restart();
  }

  public async startAll(): Promise<void> {
    // 1. Start default session
    whatsappClient.start().catch((err) => {
      console.error('[SessionManager] Error starting default session:', err);
    });

    // 2. Discover and start additional accounts from database & auth folders
    const dbAccounts = db.getAccounts();
    for (const acc of dbAccounts) {
      if (acc.id !== 'default' && !this.sessions.has(acc.id)) {
        const client = new BaileysClient(acc.id, acc.name);
        this.sessions.set(acc.id, client);
        client.start().catch((err) => {
          console.error(`[SessionManager] Error starting session ${acc.id}:`, err);
        });
      }
    }

    // 3. Check for subdirectories in auth_info
    if (fs.existsSync(CONFIG.AUTH_DIR)) {
      const items = fs.readdirSync(CONFIG.AUTH_DIR, { withFileTypes: true });
      for (const item of items) {
        if (
          item.isDirectory() &&
          !item.name.startsWith('.') &&
          !item.name.includes('backup') &&
          item.name !== 'default' &&
          !this.sessions.has(item.name)
        ) {
          const client = new BaileysClient(item.name, item.name);
          this.sessions.set(item.name, client);
          db.upsertAccount(item.name, item.name, null, 0);
          client.start().catch((err) => {
            console.error(`[SessionManager] Error starting session ${item.name}:`, err);
          });
        }
      }
    }
  }
}

export const sessionManager = new SessionManager();
