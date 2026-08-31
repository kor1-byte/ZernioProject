export interface Env {
  KV: KVNamespace;
  TELEGRAM_BOT_TOKEN: string;
  ALLOWED_TG_USER_IDS: string;
  ZERNIO_HOST?: string;
  PROVIDER_KEY?: string;
}

export interface NicknameRecord {
  secret: string;
  profileId: string;
  apiKey: string;
  createdAt: number;
}

export interface TgChatRecord {
  id: string;
  type: string;
  title: string;
  lastSeen: number;
}

export interface ShardedCounts {
  total: number;
  counts: {
    slot0: number;
    slot1: number;
  };
  profileIds: {
    slot0: string;
    slot1: string;
  };
}

export interface PickedSlot {
  nick: string;
  profileId: string;
  used: number;
  apiKey: string;
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  edited_message?: TelegramMessage;
  channel_post?: TelegramMessage;
  callback_query?: unknown;
}

export interface TelegramMessage {
  message_id: number;
  from?: {
    id: number;
    is_bot: boolean;
    first_name: string;
    username?: string;
  };
  chat: {
    id: number;
    type: string;
    title?: string;
    username?: string;
  };
  date: number;
  text?: string;
  entities?: Array<{ type: string; offset: number; length: number }>;
}

export interface ZernioWebhookEvent {
  event?: string;
  accountId?: string;
  account_id?: string;
  profileId?: string;
  profile_id?: string;
  platform?: string;
  data?: Record<string, unknown>;
}
