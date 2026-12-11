// LINE Messaging API webhook shapes (only the fields we read).
// https://developers.line.biz/en/reference/messaging-api/#webhook-event-objects
export interface LineSource { type: 'user' | 'group' | 'room'; userId?: string; groupId?: string; roomId?: string }

export interface LineMessageContent {
  id: string;
  type: 'text' | 'image' | 'video' | 'audio' | 'file' | 'location' | 'sticker';
  text?: string;
  fileName?: string;
  fileSize?: number;
  duration?: number;
  contentProvider?: { type: 'line' | 'external'; originalContentUrl?: string };
}

export interface LineEvent {
  type: 'message' | 'follow' | 'unfollow' | 'postback' | 'join' | 'leave' | 'unsend' | string;
  mode?: 'active' | 'standby';
  timestamp: number;
  source?: LineSource;
  webhookEventId?: string;
  deliveryContext?: { isRedelivery?: boolean };
  replyToken?: string;
  message?: LineMessageContent;
  postback?: { data: string };
}

export interface LineWebhookBody { destination?: string; events?: LineEvent[] }

export type LineQuickReplyItem = { type: 'action'; action: { type: 'postback'; label: string; data: string; displayText?: string } };
export type LineOutMessage =
  | { type: 'text'; text: string; quickReply?: { items: LineQuickReplyItem[] } }
  | { type: 'image'; originalContentUrl: string; previewImageUrl: string; quickReply?: { items: LineQuickReplyItem[] } };
