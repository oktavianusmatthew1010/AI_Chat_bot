// Shapes mirror docs/livechat-api.md §5 + §6. Add fields as we observe
// them in real payloads during Phase 1+2 validation.

export interface LiveChatEventMessage {
  id: string;
  custom_id?: string;
  type: 'message' | 'system_message' | 'file' | 'rich_message' | 'filled_form';
  author_id: string;
  created_at: string; // RFC 3339
  text?: string;
  visibility?: 'all' | 'agents';
  postback?: { id: string; thread_id?: string; event_id?: string; type?: string; value?: string };
  properties?: Record<string, unknown>;
  // File events (type='file') carry the uploaded asset. LiveChat exposes the
  // public URL on the event itself plus a content_type / name.
  url?: string;
  name?: string;
  content_type?: string;
  thumbnails?: Record<string, string>;
}

export interface IncomingEventWebhook {
  webhook_id: string;
  secret_key: string;
  action: 'incoming_event';
  organization_id: string;
  payload: {
    chat_id: string;
    thread_id: string;
    event: LiveChatEventMessage;
  };
  additional_data?: {
    chat_properties?: Record<string, unknown>;
    chat_presence_user_ids?: string[];
  };
}

export interface IncomingChatWebhook {
  webhook_id: string;
  secret_key: string;
  action: 'incoming_chat';
  organization_id: string;
  payload: {
    chat: {
      id: string;
      users?: Array<{ id: string; type?: string; present_in_groups?: number[] }>;
      properties?: Record<string, unknown>;
      thread?: { id?: string };
    };
  };
}

export interface ChatDeactivatedWebhook {
  webhook_id: string;
  secret_key: string;
  action: 'chat_deactivated';
  organization_id: string;
  payload: {
    chat_id: string;
    thread_id?: string;
    user_id?: string;
  };
}

// For rich-message button presses (queue's "Continue with AI" button). Shape
// per docs/livechat-api.md's `incoming_rich_message_postback` skeleton +
// LiveChat's public Agent Chat API docs — NOT yet confirmed against a real
// captured payload (see docs/livechat-api.md's own caveat). Verify live once
// deployed and adjust this type if the real payload differs.
export interface IncomingRichMessagePostbackWebhook {
  webhook_id: string;
  secret_key: string;
  action: 'incoming_rich_message_postback';
  organization_id: string;
  payload: {
    user_id: string;
    chat_id: string;
    thread_id?: string;
    event_id?: string;
    postback: { id: string; toggled?: boolean; button_type?: string; button_value?: string };
  };
}

export type AnyWebhook =
  | IncomingEventWebhook
  | IncomingChatWebhook
  | ChatDeactivatedWebhook
  | IncomingRichMessagePostbackWebhook
  | { action: string; secret_key: string; [k: string]: unknown };

export interface SendEventBody {
  chat_id: string;
  event:
    // deferMenu: this text is immediately followed by scenario image(s) for the
    // SAME reply — a channel that renders a tappable shortcut menu alongside
    // messages (Telegram) should hold off attaching it here and attach it to
    // the last image instead, so the menu doesn't appear to "overlap" ahead of
    // content that hasn't arrived yet. Ignored by channels with no such concept.
    // noMenu: never attach the topic menu (Telegram) — a human is handling the
    // chat; the menu buttons belong to the AI only (owner 2026-10-20).
    | { type: 'message'; text: string; visibility?: 'all' | 'agents'; deferMenu?: boolean; noMenu?: boolean }
    | { type: 'file'; url: string; visibility?: 'all' | 'agents' }
    | {
        type: 'rich_message';
        template_id: 'cards';
        // buttons: NOT yet confirmed against a real captured LiveChat payload
        // (see IncomingRichMessagePostbackWebhook above) — shape per LiveChat's
        // public Agent Chat API docs (platform.text.com). postback_id is what
        // comes back as `postback.id` on the button-press webhook.
        elements: Array<{
          title?: string;
          subtitle?: string;
          image?: { url: string; name?: string };
          buttons?: Array<{ text: string; postback_id: string; type?: 'url' | 'phone' | 'webview' | 'message'; value?: string }>;
        }>;
        visibility?: 'all' | 'agents';
      };
}

export interface TransferChatBody {
  id: string; // chat_id
  target: { type: 'group' | 'agent'; ids: Array<number | string> };
}
