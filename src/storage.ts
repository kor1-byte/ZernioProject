import type { NicknameRecord, TgChatRecord } from "./types";

export function nickKey(nickname: string): string {
  return `key:${nickname}`;
}

export function tgChatKey(chatId: string | number): string {
  return `tg:chat:${chatId}`;
}

export function dedupKey(suffix: string): string {
  return `dedup:${suffix}`;
}

export function awaitingKey(chatId: string | number): string {
  return `tg:awaiting:${chatId}`;
}

export function stateKey(state: string): string {
  return `state:${state}`;
}

// Nickname records

export async function getNickname(
  kv: KVNamespace,
  nickname: string,
): Promise<NicknameRecord | null> {
  const raw = await kv.get(nickKey(nickname));
  if (!raw) return null;
  try {
    return JSON.parse(raw) as NicknameRecord;
  } catch {
    return null;
  }
}

export async function putNickname(
  kv: KVNamespace,
  nickname: string,
  record: NicknameRecord,
): Promise<void> {
  await kv.put(nickKey(nickname), JSON.stringify(record));
}

export async function deleteNickname(
  kv: KVNamespace,
  nickname: string,
): Promise<void> {
  await kv.delete(nickKey(nickname));
}

export async function listNicknames(kv: KVNamespace): Promise<Array<{ nick: string; record: NicknameRecord }>> {
  const result: Array<{ nick: string; record: NicknameRecord }> = [];
  let cursor: string | undefined = undefined;
  // KV list is eventually consistent; paginate
  while (true) {
    const page: KVNamespaceListResult<unknown> = await kv.list({ prefix: "key:", cursor });
    for (const key of page.keys) {
      const nick = key.name.slice(4); // strip "key:"
      const raw = await kv.get(key.name);
      if (!raw) continue;
      try {
        const rec = JSON.parse(raw) as NicknameRecord;
        // filter out non-nickname keys if any (ensure record has apiKey/profileId)
        if (rec && typeof rec.apiKey === "string" && typeof rec.profileId === "string") {
          result.push({ nick, record: rec });
        }
      } catch {
        // ignore parse errors
      }
    }
    if (page.list_complete) break;
    cursor = page.cursor;
  }
  return result;
}

// Telegram chat records

export async function getTgChat(kv: KVNamespace, chatId: string | number): Promise<TgChatRecord | null> {
  const raw = await kv.get(tgChatKey(chatId));
  if (!raw) return null;
  try {
    return JSON.parse(raw) as TgChatRecord;
  } catch {
    return null;
  }
}

export async function putTgChat(kv: KVNamespace, chatId: string | number, rec: TgChatRecord): Promise<void> {
  await kv.put(tgChatKey(chatId), JSON.stringify(rec));
}

export async function listTgChats(kv: KVNamespace): Promise<TgChatRecord[]> {
  const out: TgChatRecord[] = [];
  let cursor: string | undefined = undefined;
  while (true) {
    const page: KVNamespaceListResult<unknown> = await kv.list({ prefix: "tg:chat:", cursor });
    for (const k of page.keys) {
      const raw = await kv.get(k.name);
      if (!raw) continue;
      try {
        out.push(JSON.parse(raw) as TgChatRecord);
      } catch {}
    }
    if (page.list_complete) break;
    cursor = page.cursor;
  }
  return out;
}

// Deduplication

export async function isDeduped(kv: KVNamespace, keySuffix: string): Promise<boolean> {
  const v = await kv.get(dedupKey(keySuffix));
  return v !== null;
}

export async function setDedup(kv: KVNamespace, keySuffix: string, ttlSeconds = 120): Promise<void> {
  await kv.put(dedupKey(keySuffix), "1", { expirationTtl: ttlSeconds });
}

export async function clearDedup(kv: KVNamespace, keySuffix: string): Promise<void> {
  await kv.delete(dedupKey(keySuffix));
}

// Awaiting state for Telegram /add flow

export async function getAwaiting(kv: KVNamespace, chatId: string | number): Promise<string | null> {
  return kv.get(awaitingKey(chatId));
}

export async function setAwaiting(kv: KVNamespace, chatId: string | number, value: string, ttlSeconds = 300): Promise<void> {
  await kv.put(awaitingKey(chatId), value, { expirationTtl: ttlSeconds });
}

export async function clearAwaiting(kv: KVNamespace, chatId: string | number): Promise<void> {
  await kv.delete(awaitingKey(chatId));
}

export interface StatePayload {
  nick: string;
  profileId: string;
  finalRedirect: string;
  used: number;
  totalBefore: number;
  createdAt: number;
}

export async function getState(kv: KVNamespace, state: string): Promise<StatePayload | null> {
  const raw = await kv.get(stateKey(state));
  if (!raw) return null;
  try {
    return JSON.parse(raw) as StatePayload;
  } catch {
    return null;
  }
}

export async function putState(kv: KVNamespace, state: string, payload: StatePayload, ttlSeconds = 600): Promise<void> {
  await kv.put(stateKey(state), JSON.stringify(payload), { expirationTtl: ttlSeconds });
}

export async function deleteState(kv: KVNamespace, state: string): Promise<void> {
  await kv.delete(stateKey(state));
}

// Chat upsert helper

export async function upsertChat(
  kv: KVNamespace,
  chatId: number,
  type: string,
  title: string,
): Promise<void> {
  const existing = await getTgChat(kv, chatId);
  const rec: TgChatRecord = {
    id: String(chatId),
    type: type || existing?.type || "private",
    title: title || existing?.title || String(chatId),
    lastSeen: Date.now(),
  };
  await putTgChat(kv, chatId, rec);
}
