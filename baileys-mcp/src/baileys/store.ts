import type { ChatSummary, StoredMessage } from './types.js';
import { db, type MessageFilter, type DbStats } from '../db/database.js';

export class WhatsAppStore {
  public setContact(id: string, name?: string, notify?: string, accountId = 'default') {
    db.upsertContact(id, name, notify, accountId);
  }

  public setContactsBatch(contacts: { id: string; name?: string; notify?: string }[], accountId = 'default') {
    db.upsertContactsBatch(contacts, accountId);
  }

  public getContact(id: string, accountId?: string) {
    return db.getContact(id, accountId);
  }

  public searchContacts(query: string, limit = 20, accountId?: string) {
    return db.searchContacts(query, limit, accountId);
  }

  public upsertChat(chat: Partial<ChatSummary> & { id: string }, accountId = 'default') {
    db.upsertChat(chat, accountId);
  }

  public upsertChatsBatch(chats: (Partial<ChatSummary> & { id: string })[], accountId = 'default') {
    db.upsertChatsBatch(chats, accountId);
  }

  public addMessage(msg: StoredMessage, rawJson?: any, accountId = 'default') {
    db.addMessage(msg, rawJson, accountId);
  }

  public addMessagesBatch(messages: { msg: StoredMessage; rawJson?: any }[], accountId = 'default') {
    db.addMessagesBatch(messages, accountId);
  }

  public getChats(limit = 50, offset = 0, accountId?: string): ChatSummary[] {
    return db.getChats(limit, offset, accountId);
  }

  public getGroups(limit = 300, offset = 0, accountId?: string, search?: string): ChatSummary[] {
    return db.getGroups(limit, offset, accountId, search);
  }

  public getUnreadSummary(accountId?: string) {
    return db.getUnreadSummary(accountId);
  }

  public getMessages(jid: string | string[], limit = 50, offset = 0, accountId?: string): StoredMessage[] {
    return db.getMessages(jid, limit, offset, accountId);
  }

  public getSharedLinks(chatId?: string, limit = 50, accountId?: string) {
    return db.getSharedLinks(chatId, limit, accountId);
  }

  public getSharedMedia(chatId?: string, limit = 50, accountId?: string) {
    return db.getSharedMedia(chatId, limit, accountId);
  }

  public searchMessages(options: MessageFilter) {
    return db.searchMessages(options);
  }

  public getRecentConversations(hours = 24, limit = 20, accountId?: string) {
    return db.getRecentConversations(hours, limit, accountId);
  }

  public markChatAsRead(chatId: string, accountId = 'default') {
    db.markChatAsRead(chatId, accountId);
  }

  public getStats(accountId?: string): DbStats {
    return db.getStats(accountId);
  }

  public addScheduledMessage(msg: { id: string, targetJid: string, messageType: string, payload: string, accountId: string, scheduledAt: number }) {
    db.addScheduledMessage(msg);
  }

  public getPendingScheduledMessages() {
    return db.getPendingScheduledMessages();
  }

  public updateScheduledMessageStatus(id: string, status: string) {
    db.updateScheduledMessageStatus(id, status);
  }

  public getAllScheduledMessages(status?: string, limit?: number) {
    return db.getAllScheduledMessages(status, limit);
  }

  public getScheduledMessageById(id: string) {
    return db.getScheduledMessageById(id);
  }

  public cancelScheduledMessage(id: string) {
    return db.cancelScheduledMessage(id);
  }

  public deleteScheduledMessage(id: string) {
    return db.deleteScheduledMessage(id);
  }
}

export const store = new WhatsAppStore();
