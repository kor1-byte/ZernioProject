import type { Env } from "./types";
import * as Storage from "./storage";
import {
  isZernioKey,
  normalizeHost,
  probeZernioKey,
  ensureProfile,
  countForNickSharded,
} from "./zernio";

// ---------------------------------------------------------------------------
// Telegram helpers
// ---------------------------------------------------------------------------

export async function sendTelegramMessage(
  env: Env,
  chatId: number | string,
  text: string,
  parseMode: "Markdown" | "HTML" | undefined = "Markdown",
): Promise<void> {
  if (!env.TELEGRAM_BOT_TOKEN) {
    console.error("TELEGRAM_BOT_TOKEN not set");
    return;
  }
  const url = `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`;
  const body: Record<string, unknown> = {
    chat_id: chatId,
    text,
  };
  if (parseMode) body["parse_mode"] = parseMode;
  // Disable preview for script tags
  body["disable_web_page_preview"] = true;
  await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function sendTelegramSuccess(
  env: Env,
  nick: string,
  accountId?: string,
): Promise<void> {
  const chats = await Storage.listTgChats(env.KV);
  const text = `✅ *${escapeMarkdown(nick)}* — Google Ads connected`;
  // Broadcast to all known chats; if none, skip
  for (const c of chats) {
    await sendTelegramMessage(env, c.id, text, "Markdown");
  }
  // Also dedup per nick+accountId is handled by caller
}

export async function broadcastNoFree(
  env: Env,
  dedupKey: string,
  redirect: string,
  ctx?: ExecutionContext,
): Promise<void> {
  const dedupSuffix = `no_free:${redirect}`;
  if (await Storage.isDeduped(env.KV, dedupSuffix)) return;
  await Storage.setDedup(env.KV, dedupSuffix, 120);
  const chats = await Storage.listTgChats(env.KV);
  const text = `⚠️ All nicknames have 2/2 — no free capacity for redirect: ${redirect}`;
  const promises = chats.map((c) => sendTelegramMessage(env, c.id, text));
  if (ctx) ctx.waitUntil(Promise.all(promises));
  else await Promise.all(promises);
}

function escapeMarkdown(s: string): string {
  // Simple escape for _ * ` [
  return s.replace(/([_*`\[\]])/g, "\\$1");
}

// ---------------------------------------------------------------------------
// Auth gating
// ---------------------------------------------------------------------------

function parseAllowedIds(env: Env): number[] {
  const raw = env.ALLOWED_TG_USER_IDS || "";
  return raw
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean)
    .map((x) => Number(x))
    .filter((n) => !isNaN(n) && n > 0);
}

export async function isAuthorized(
  env: Env,
  fromId: number | undefined,
  chatId: number,
  chatType: string,
): Promise<boolean> {
  const allowed = parseAllowedIds(env);
  if (allowed.length === 0) return false; // fail closed

  if (chatType === "private") {
    if (!fromId) return false;
    return allowed.includes(fromId);
  }

  // For groups/supergroups, check via getChatMember for each allowed user
  if (chatType === "group" || chatType === "supergroup") {
    if (!env.TELEGRAM_BOT_TOKEN) return false;
    for (const uid of allowed) {
      try {
        const url = `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/getChatMember?chat_id=${chatId}&user_id=${uid}`;
        const res = await fetch(url);
        if (!res.ok) continue;
        const data = (await res.json()) as Record<string, unknown>;
        const result = data["result"] as Record<string, unknown> | undefined;
        const status = result?.["status"] as string | undefined;
        if (status === "member" || status === "administrator" || status === "creator") {
          return true;
        }
      } catch {}
    }
    return false;
  }

  // channel or other -> check private-style
  if (fromId) return allowed.includes(fromId);
  return false;
}

// ---------------------------------------------------------------------------
// Command handlers
// ---------------------------------------------------------------------------

const NICK_RE = /^[a-z0-9_-]{1,64}$/;

function helpText(origin?: string): string {
  const o = origin || "https://YOUR-WORKER.workers.dev";
  return [
    "*ZernioProject — Commands*",
    "",
    "/add — add nickname(s). After /add, send lines like:",
    "  `shop1 sk_xxx`",
    "  `shop2 zrk_xxx`",
    "",
    "/list — live capacity for all nicknames (e.g. shop1 — 1/2)",
    "/health — detailed health of all nicknames",
    "/remove <nickname> — delete KV record (Zernio profile stays)",
    "/rename <old> <new> — rename nickname",
    "/getscript https://client.com/thanks — get embed script",
    "/help — this help",
    "/start — welcome",
    "",
    `Embed example:`,
    "`<script src=\"" + o + "/embed.js\" data-redirect=\"https://yoursite.com/thanks\"></script>`",
  ].join("\n");
}

export async function handleTelegramUpdate(
  env: Env,
  update: import("./types").TelegramUpdate,
  origin: string,
  ctx: ExecutionContext,
): Promise<void> {
  const msg = update.message || update.edited_message || update.channel_post;
  if (!msg || !msg.text) return;

  const text = msg.text.trim();
  const chatId = msg.chat.id;
  const chatType = msg.chat.type || "private";
  const fromId = msg.from?.id;
  const chatTitle = msg.chat.title || msg.chat.username || String(chatId);

  // Upsert chat record
  await Storage.upsertChat(env.KV, chatId, chatType, chatTitle);

  // Check awaiting state first (for /add flow)
  const awaiting = await Storage.getAwaiting(env.KV, chatId);
  if (awaiting === "add" && !text.startsWith("/")) {
    // This is the reply to /add
    const authorized = await isAuthorized(env, fromId, chatId, chatType);
    if (!authorized) {
      await sendTelegramMessage(env, chatId, "⛔ allowlist");
      await Storage.clearAwaiting(env.KV, chatId);
      return;
    }
    await handleAddLines(env, chatId, text, origin);
    await Storage.clearAwaiting(env.KV, chatId);
    return;
  }

  // Parse command
  const cmd = text.split(/\s+/)[0].split("@")[0]; // strip @botname

  // For commands, check auth (except help/start which still require auth for management)
  // But we want to gate all management commands. help/start can be shown to anyone? Spec says fail closed and rejection for management. We'll allow help/start without auth but still mention allowlist if not authorized for protected ops.
  if (cmd === "/start" || cmd === "/help") {
    await sendTelegramMessage(env, chatId, helpText(origin), "Markdown");
    return;
  }

  // For all other commands, require auth
  const authorized = await isAuthorized(env, fromId, chatId, chatType);
  if (!authorized) {
    await sendTelegramMessage(env, chatId, "⛔ allowlist");
    return;
  }

  switch (cmd) {
    case "/add": {
      // Store awaiting state
      await Storage.setAwaiting(env.KV, chatId, "add", 300);
      await sendTelegramMessage(
        env,
        chatId,
        "Send nickname and Zernio API key pairs, one per line:\n`shop1 sk_xxx`\n`shop2 zrk_xxx`\nEach line must contain: `<nickname> <sk_...|zrk_...>`",
        "Markdown",
      );
      break;
    }
    case "/list": {
      await handleList(env, chatId);
      break;
    }
    case "/health": {
      await handleHealth(env, chatId);
      break;
    }
    case "/remove": {
      const parts = text.split(/\s+/);
      const nick = parts[1];
      if (!nick) {
        await sendTelegramMessage(env, chatId, "Usage: /remove <nickname>");
        break;
      }
      await handleRemove(env, chatId, nick);
      break;
    }
    case "/rename": {
      const parts = text.split(/\s+/);
      const oldNick = parts[1];
      const newNick = parts[2];
      if (!oldNick || !newNick) {
        await sendTelegramMessage(env, chatId, "Usage: /rename <old> <new>");
        break;
      }
      await handleRename(env, chatId, oldNick, newNick);
      break;
    }
    case "/getscript": {
      const parts = text.split(/\s+/);
      const redirect = parts[1];
      if (!redirect) {
        await sendTelegramMessage(env, chatId, "Usage: /getscript https://client.com/thanks");
        break;
      }
      try {
        new URL(redirect);
      } catch {
        await sendTelegramMessage(env, chatId, "Invalid URL: " + redirect);
        break;
      }
      const script = `<script src="${origin}/embed.js" data-redirect="${redirect}"></script>`;
      await sendTelegramMessage(env, chatId, "`" + script + "`", "Markdown");
      break;
    }
    default: {
      // If awaiting add but user sent command instead of lines, clear awaiting?
      // Ignore unknown commands
      if (text.startsWith("/")) {
        await sendTelegramMessage(env, chatId, `Unknown command: ${cmd}\n\n` + helpText(origin), "Markdown");
      }
      break;
    }
  }
}

async function handleAddLines(env: Env, chatId: number, text: string, origin: string): Promise<void> {
  const host = normalizeHost(env.ZERNIO_HOST);
  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length === 0) {
    await sendTelegramMessage(env, chatId, "No lines provided. Send `<nickname> <key>`");
    return;
  }

  const results: string[] = [];

  for (const line of lines) {
    const parts = line.split(/\s+/);
    if (parts.length < 2) {
      results.push(`❌ \`${line}\` — requires \`<nickname> <sk_...|zrk_...>\``);
      continue;
    }
    const nick = parts[0].toLowerCase();
    const key = parts[1];

    if (!NICK_RE.test(nick)) {
      results.push(`❌ \`${nick}\` — invalid nickname (a-z0-9_- 1-64)`);
      continue;
    }
    if (!isZernioKey(key)) {
      results.push(`❌ \`${nick}\` — key must start with sk_ or zrk_`);
      continue;
    }

    // Probe key
    let ok: boolean;
    try {
      ok = await probeZernioKey(host, key);
    } catch (e) {
      results.push(`❌ \`${nick}\` — probe error: ${String(e)}`);
      continue;
    }
    if (!ok) {
      results.push(`❌ \`${nick}\` — invalid Zernio key (probe failed)`);
      continue;
    }

    // Ensure profile
    let profileId: string;
    try {
      profileId = await ensureProfile(host, key, nick);
    } catch (e) {
      results.push(`❌ \`${nick}\` — ensureProfile failed: ${String(e)}`);
      continue;
    }

    const rec = {
      secret: profileId,
      profileId,
      apiKey: key,
      createdAt: Date.now(),
    };
    await Storage.putNickname(env.KV, nick, rec);

    // Clear no-free dedup when new capacity added
    // We clear globally by deleting known dedup keys? We list dedup keys?
    // Simpler: try to clear dedup for common redirects — but we don't know them.
    // We iterate KV for dedup:no_free:* and delete
    try {
      let cursor: string | undefined = undefined;
      while (true) {
        const page: KVNamespaceListResult<unknown> = await env.KV.list({ prefix: "dedup:no_free:", cursor });
        for (const k of page.keys) {
          await env.KV.delete(k.name);
        }
        if (page.list_complete) break;
        cursor = page.cursor;
      }
    } catch {}

    // Report capacity
    let cap = "0/2";
    try {
      const counts = await countForNickSharded(host, key, nick);
      cap = `${counts.total}/2`;
    } catch {}
    const embed = `<script src="${origin}/embed.js" data-redirect="https://yoursite.com/thanks"></script>`;
    results.push(`✅ \`${nick}\` — ${cap} — profile \`${profileId.slice(0, 8)}...\`\n   Embed: \`${embed}\``);
  }

  await sendTelegramMessage(env, chatId, results.join("\n\n"), "Markdown");
}

async function handleList(env: Env, chatId: number): Promise<void> {
  const host = normalizeHost(env.ZERNIO_HOST);
  const entries = await Storage.listNicknames(env.KV);
  if (entries.length === 0) {
    await sendTelegramMessage(env, chatId, "No nicknames configured. Use /add");
    return;
  }
  entries.sort((a, b) => a.nick.localeCompare(b.nick));
  const lines: string[] = [];
  for (const { nick, record } of entries) {
    try {
      const counts = await countForNickSharded(host, record.apiKey, nick);
      lines.push(`${nick} — ${counts.total}/2`);
    } catch (e) {
      lines.push(`${nick} — error: ${String(e).slice(0, 80)}`);
    }
  }
  await sendTelegramMessage(env, chatId, lines.join("\n"));
}

async function handleHealth(env: Env, chatId: number): Promise<void> {
  const host = normalizeHost(env.ZERNIO_HOST);
  const entries = await Storage.listNicknames(env.KV);
  if (entries.length === 0) {
    await sendTelegramMessage(env, chatId, "No nicknames configured.");
    return;
  }
  entries.sort((a, b) => a.nick.localeCompare(b.nick));
  const lines: string[] = ["*Health* — provider: zernio", ""];
  for (const { nick, record } of entries) {
    try {
      const c = await countForNickSharded(host, record.apiKey, nick);
      lines.push(
        `${nick} — used ${c.total} / capacity 2 — free ${2 - c.total} — provider zernio — slot0 ${c.counts.slot0}/1 slot1 ${c.counts.slot1}/1`,
      );
    } catch (e) {
      lines.push(`${nick} — error ${String(e).slice(0, 80)}`);
    }
  }
  await sendTelegramMessage(env, chatId, lines.join("\n"), "Markdown");
}

async function handleRemove(env: Env, chatId: number, nick: string): Promise<void> {
  const rec = await Storage.getNickname(env.KV, nick);
  if (!rec) {
    await sendTelegramMessage(env, chatId, `Not found: ${nick}`);
    return;
  }
  await Storage.deleteNickname(env.KV, nick);
  await sendTelegramMessage(env, chatId, `🗑️ Removed \`${nick}\` (Zernio profile kept)`, "Markdown");
}

async function handleRename(env: Env, chatId: number, oldNick: string, newNickRaw: string): Promise<void> {
  const newNick = newNickRaw.toLowerCase();
  if (!NICK_RE.test(newNick)) {
    await sendTelegramMessage(env, chatId, `Invalid new nickname: ${newNick} (a-z0-9_- 1-64)`);
    return;
  }
  const rec = await Storage.getNickname(env.KV, oldNick);
  if (!rec) {
    await sendTelegramMessage(env, chatId, `Not found: ${oldNick}`);
    return;
  }
  const existing = await Storage.getNickname(env.KV, newNick);
  if (existing) {
    await sendTelegramMessage(env, chatId, `Target already exists: ${newNick}`);
    return;
  }
  // Create/update new record, reuse profileId/apiKey
  await Storage.putNickname(env.KV, newNick, rec);
  await Storage.deleteNickname(env.KV, oldNick);
  await sendTelegramMessage(env, chatId, `✏️ Renamed \`${oldNick}\` → \`${newNick}\``, "Markdown");
}
