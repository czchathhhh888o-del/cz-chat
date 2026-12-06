export interface SelfUser {
  authUid: string;
  uid: string;
  email: string;
  displayName: string;
  about: string;
  avatarColor: string;
  avatarUrl: string;
  lastSeen: number;
  createdAt: number;
}

export interface PublicUser {
  authUid: string;
  uid: string;
  displayName: string;
  about: string;
  avatarColor: string;
  avatarUrl: string;
  lastSeen: number;
  isOnline?: boolean;
}

export interface ChatSummary {
  convId: string;
  peer: PublicUser;
  isFriend: boolean;
  blockedByMe: boolean;
  blockedByPeer: boolean;
  pinned: boolean;
  muted: boolean;
  archived: boolean;
  clearedAt: number;
  isPeerTyping: boolean;
  unreadCount: number;
  lastMessage: {
    id: string;
    senderUid: string;
    type: 'text' | 'image' | 'audio' | 'system' | 'none';
    content: string;
    status: 'sent' | 'delivered' | 'read';
    deletedForEveryone: boolean;
    createdAt: number;
  } | null;
  sortTime: number;
}

export interface ChatMessage {
  id: string;
  conversationId: string;
  senderAuthUid: string;
  receiverAuthUid: string;
  senderUid: string;
  receiverUid: string;
  type: 'text' | 'image' | 'audio' | 'system';
  content: string;
  mediaData: string;
  replyToId: string;
  reactions: Record<string, string>;
  status: 'sent' | 'delivered' | 'read';
  deletedForEveryone: boolean;
  deletedForUids: string[];
  starredByUids: string[];
  starred: boolean;
  createdAt: number;
}

export interface FriendRequestItem {
  requestId: string;
  senderAuthUid: string;
  receiverAuthUid: string;
  requestedAt: number;
  user: PublicUser;
}

export interface BlockedUserItem {
  blockId: string;
  blockedAt: number;
  user: PublicUser;
}

export interface StatusItem {
  id: string;
  authorAuthUid: string;
  authorUid: string;
  authorName: string;
  authorAvatarColor: string;
  authorAvatarUrl: string;
  type: 'text' | 'image';
  content: string;
  bgColor: string;
  mediaData: string;
  viewedByUids: string[];
  viewedByMe: boolean;
  viewCount: number;
  createdAt: number;
  expiresAt: number;
}

export interface CallLogItem {
  id: string;
  direction: 'incoming' | 'outgoing';
  peer: {
    authUid: string;
    uid: string;
    displayName: string;
    avatarColor: string;
    avatarUrl: string;
  };
  callType: 'audio' | 'video';
  status: 'ringing' | 'answered' | 'missed' | 'declined' | 'ended';
  durationSec: number;
  startedAt: number;
}

export interface ActiveCallState {
  callId: string;
  peer: PublicUser;
  callType: 'audio' | 'video';
  direction: 'incoming' | 'outgoing';
  phase: 'ringing' | 'connecting' | 'connected';
  startedAt?: number;
  pendingOfferSdp?: RTCSessionDescriptionInit;
  connectionNote?: string;
  signalingReady?: boolean;
}

export type MainTab = 'chats' | 'updates' | 'friends' | 'calls';
export type ChatWallpaper = 'doodle' | 'emerald' | 'slate' | 'sand';
