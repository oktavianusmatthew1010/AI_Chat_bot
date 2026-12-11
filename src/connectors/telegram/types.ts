// Minimal Telegram Bot API shapes — only what v1 needs (message updates with
// text or a photo). See https://core.telegram.org/bots/api#update.

export interface TelegramUser {
  id: number;
  is_bot?: boolean;
  username?: string;
}

export interface TelegramPhotoSize {
  file_id: string;
  file_unique_id: string;
  width: number;
  height: number;
  file_size?: number;
}

// A file sent as a document (not a compressed photo), e.g. a customer's PDF.
export interface TelegramDocument {
  file_id: string;
  file_unique_id: string;
  file_name?: string;
  mime_type?: string;
  file_size?: number;
}

export interface TelegramMessage {
  message_id: number;
  from?: TelegramUser;
  chat: { id: number; type: string };
  date: number; // unix seconds
  text?: string;
  caption?: string;
  // Multiple resolutions, smallest first — the last entry is the largest.
  photo?: TelegramPhotoSize[];
  document?: TelegramDocument;
  // Member videos (owner 2026-11-04, max 10 MB): a normal video or a round video note.
  video?: { file_id: string; file_size?: number; mime_type?: string; file_name?: string };
  video_note?: { file_id: string; file_size?: number };
}

// An inline-keyboard button tap (src/connectors/telegram/menu.ts). `data` is
// only absent for non-callback-button query types this bot never sends
// (e.g. inline query results), so it's effectively always present here.
export interface TelegramCallbackQuery {
  id: string;
  from?: TelegramUser;
  message?: TelegramMessage;
  data?: string;
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
  // edited_message / channel_post / etc. are intentionally left untyped here
  // — the webhook route acks (200) and ignores them.
  [k: string]: unknown;
}

// Every Telegram Bot API response is wrapped like this — unlike LiveChat's
// flat body. Callers must unwrap `result` and treat ok:false as an error.
export interface TelegramApiResponse<T> {
  ok: boolean;
  result?: T;
  description?: string;
  error_code?: number;
}

export interface TelegramSentMessage {
  message_id: number;
  chat: { id: number };
}

export interface TelegramFile {
  file_id: string;
  file_unique_id: string;
  file_size?: number;
  file_path?: string;
}
