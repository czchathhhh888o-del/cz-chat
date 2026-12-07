import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  getRedirectResult,
  onAuthStateChanged,
  reauthenticateWithPopup,
  signOut,
} from 'firebase/auth';
import {
  arrayUnion,
  collection,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  updateDoc,
  where,
  type Unsubscribe,
} from 'firebase/firestore';
import {
  Archive,
  Check,
  CheckCheck,
  CircleDot,
  Copy,
  Flame,
  LayoutGrid,
  Lock,
  MessageCircle,
  MessageSquarePlus,
  Moon,
  Phone,
  Pin,
  Search,
  Settings,
  Sun,
  UserPlus,
  Users,
  VolumeX,
  X,
} from 'lucide-react';
import { AnimatePresence, motion, MotionConfig } from 'motion/react';
import { AddFriendModal } from './components/AddFriendModal';
import { AuthScreen } from './components/AuthScreen';
import { Avatar } from './components/Avatar';
import { CallOverlay } from './components/CallOverlay';
import { CallsTab } from './components/CallsTab';
import { EmojiRainOverlay, type RainEffectKind } from './components/ChatFunTools';
import { ChatWindow } from './components/ChatWindow';
import { CZLogo } from './components/CZLogo';
import { FeaturesHubModal } from './components/FeaturesHubModal';
import { FriendsTab } from './components/FriendsTab';
import { GroupChatModal } from './components/GroupChatModal';
import { GroupChatWindow } from './components/GroupChatWindow';
import { LegalView, type LegalDocType } from './components/LegalModals';
import { OfflineIndicator } from './components/OfflineIndicator';
import { PlayStoreCenterModal } from './components/PlayStoreCenterModal';
import { PWAInstallButton } from './components/PWAInstallButton';
import { SettingsDrawer } from './components/SettingsDrawer';
import { UpdatesTab } from './components/UpdatesTab';
import {
  getVaultConfig,
  PinSetupModal,
  saveVaultConfig,
  VaultLockScreen,
  type VaultConfig,
} from './components/VaultLockScreen';
import firebaseConfig from '../firebase-applet-config.json';
import {
  firebaseAuth,
  firestoreDb,
  googleProvider,
  handleFirestoreError,
  OperationType,
} from './firebase';
import {
  isNativeAndroidAuthAvailable,
  reauthenticateWithNativeGoogle,
  requestNativeNotificationPermission,
  setNativeSecureScreen,
  showNativeNotification,
  signOutNativeGoogle,
} from './lib/nativeGoogleAuth';
import { useBackHandler } from './lib/backHandler';
import { formatChatTimestamp } from './lib/api';
import {
  createCallSession,
  deleteMyAccountData,
  ensureUserAccount,
  fetchAllStatuses,
  mapCallDocsToLogs,
  mapCzDocToPublicUser,
  markMessagesRead,
  pairId,
  pickAvatarColor,
  respondFriendRequest,
  sendChatMessage,
  setPresence,
  setTypingIndicator,
  tsToMillis,
  updateCallSession,
  type PlainIceCandidate,
} from './lib/czStore';
import type {
  ActiveCallState,
  BlockedUserItem,
  CallLogItem,
  ChatHubTool,
  ChatMessage,
  ChatMessageType,
  ChatSummary,
  ChatWallpaper,
  FriendRequestItem,
  GroupChat,
  MainTab,
  PublicUser,
  ScheduledMessageItem,
  SelfUser,
  StatusItem,
} from './types';

const RTC_CONFIG: RTCConfiguration = {
  iceCandidatePoolSize: 10,
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
    { urls: 'stun:stun3.l.google.com:19302' },
    { urls: 'stun:stun4.l.google.com:19302' },
  ],
};

interface RawFriendRequest {
  id: string;
  senderUid: string;
  receiverUid: string;
  senderCzUid: string;
  receiverCzUid: string;
  status: 'pending' | 'accepted' | 'declined';
  createdAt: number;
  updatedAt: number;
}

interface RawBlock {
  id: string;
  blockerUid: string;
  blockedUid: string;
  blockerCzUid: string;
  blockedCzUid: string;
  createdAt: number;
}

interface RawConversation {
  id: string;
  userA: string;
  userB: string;
  userACzUid: string;
  userBCzUid: string;
  typingA: boolean;
  typingB: boolean;
  lastMessageId: string;
  lastMessageText: string;
  lastMessageType: ChatMessageType | 'none';
  lastMessageSenderUid: string;
  lastMessageStatus: 'sent' | 'delivered' | 'read';
  lastMessageDeleted: boolean;
  disappearSec: number;
  vanishMode: boolean;
  clearedBothAt: number;
  streakCount: number;
  streakDay: string;
  createdAt: number;
  updatedAt: number;
}

interface RawChatPref {
  id: string;
  userUid: string;
  peerUid: string;
  pinned: boolean;
  muted: boolean;
  archived: boolean;
  clearedAt: number;
}

function fallbackPeer(authUid: string, czUid: string): PublicUser {
  return {
    authUid,
    uid: czUid,
    displayName: czUid || 'CZ User',
    about: 'Hey there! I am using CZ Chat.',
    avatarColor: pickAvatarColor(czUid || authUid),
    avatarUrl: '',
    lastSeen: 0,
    isOnline: false,
  };
}

export default function App() {
  const [booting, setBooting] = useState(true);
  const [authError, setAuthError] = useState('');
  const [selfUser, setSelfUser] = useState<SelfUser | null>(null);

  // App UI State
  const [activeTab, setActiveTab] = useState<MainTab>(() => {
    try {
      const tab = new URLSearchParams(window.location.search).get('tab');
      if (tab === 'updates' || tab === 'friends' || tab === 'calls') return tab;
    } catch {
      // ignore
    }
    return 'chats';
  });
  const [tabSwipeX, setTabSwipeX] = useState(0);
  const tabSwipeRef = useRef<{
    startX: number;
    startY: number;
    startTime: number;
    axis: 'none' | 'x' | 'y';
  } | null>(null);
  const [chatFilter, setChatFilter] = useState<'all' | 'unread' | 'archived'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [showSearchBar, setShowSearchBar] = useState(false);
  const [selectedPeerUid, setSelectedPeerUid] = useState<string | null>(null);
  const [showAddFriend, setShowAddFriend] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showPlayStoreKit, setShowPlayStoreKit] = useState(false);
  const [legalModal, setLegalModal] = useState<LegalDocType | null>(null);
  const [standaloneLegal, setStandaloneLegal] = useState<LegalDocType | null>(() => {
    try {
      const p = window.location.pathname.replace(/\/+$/, '');
      if (p === '/privacy' || p === '/privacy-policy') return 'privacy';
      if (p === '/terms' || p === '/terms-of-service') return 'terms';
      if (p === '/delete-account') return 'delete-account';
    } catch {
      // ignore
    }
    return null;
  });
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    try {
      return localStorage.getItem('cz_theme') === 'dark';
    } catch {
      return false;
    }
  });
  const [wallpaper, setWallpaper] = useState<ChatWallpaper>(() => {
    try {
      return (localStorage.getItem('cz_wallpaper') as ChatWallpaper) || 'doodle';
    } catch {
      return 'doodle';
    }
  });
  const [uidCopied, setUidCopied] = useState(false);
  const [toastMsg, setToastMsg] = useState('');

  // Vault, Anti-Screenshot, Ghost Mode, Groups, Fun & Scheduled State
  const [vaultConfig, setVaultConfig] = useState<VaultConfig>(() => getVaultConfig());
  const [vaultLocked, setVaultLocked] = useState<boolean>(() => getVaultConfig().enabled);
  const [decoyMode, setDecoyMode] = useState(false);
  const [unlockTargetPeerUid, setUnlockTargetPeerUid] = useState<string | null>(null);
  const [pendingLockPeerUid, setPendingLockPeerUid] = useState<string | null>(null);
  const [groups, setGroups] = useState<GroupChat[]>([]);
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [showCreateGroup, setShowCreateGroup] = useState(false);
  const [rainEffect, setRainEffect] = useState<RainEffectKind | null>(null);
  const [scheduledMsgs, setScheduledMsgs] = useState<ScheduledMessageItem[]>([]);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [showFeaturesHub, setShowFeaturesHub] = useState(false);
  const [showHubPinSetup, setShowHubPinSetup] = useState(false);
  const [pendingChatTool, setPendingChatTool] = useState<ChatHubTool | null>(null);

  // Raw Firestore Collections State
  const [friendReqDocs, setFriendReqDocs] = useState<RawFriendRequest[]>([]);
  const [blockDocs, setBlockDocs] = useState<RawBlock[]>([]);
  const [convDocs, setConvDocs] = useState<RawConversation[]>([]);
  const [prefDocs, setPrefDocs] = useState<RawChatPref[]>([]);
  const [callDocs, setCallDocs] = useState<Array<Record<string, unknown>>>([]);
  const [profileMap, setProfileMap] = useState<Map<string, PublicUser>>(new Map());
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [statuses, setStatuses] = useState<StatusItem[]>([]);

  // WebRTC Calling State
  const [activeCall, setActiveCall] = useState<ActiveCallState | null>(null);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [micMuted, setMicMuted] = useState(false);
  const [cameraOff, setCameraOff] = useState(false);
  const [cameraFacing, setCameraFacing] = useState<'user' | 'environment'>('user');

  const pcRef = useRef<RTCPeerConnection | null>(null);
  const pendingIceRef = useRef<RTCIceCandidateInit[]>([]);
  const localIceQueueRef = useRef<PlainIceCandidate[]>([]);
  const callSignalReadyRef = useRef(false);
  const activeCallRef = useRef<ActiveCallState | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const ringtoneTimerRef = useRef<number | null>(null);
  const callTimeoutRef = useRef<number | null>(null);
  const sentIceCountRef = useRef(0);
  const processedRemoteIceRef = useRef(0);
  const remoteDescAppliedRef = useRef(false);
  const iceRestartedRef = useRef(false);
  const handledIncomingCallIdsRef = useRef<Set<string>>(new Set());
  const knownReqIdsRef = useRef<Set<string> | null>(null);
  const knownLastMsgIdsRef = useRef<Map<string, string>>(new Map());
  const convInitDoneRef = useRef(false);
  const selectedPeerRef = useRef<string | null>(null);
  const notificationsEnabledRef = useRef(vaultConfig.notificationsEnabled);

  activeCallRef.current = activeCall;
  localStreamRef.current = localStream;
  selectedPeerRef.current = selectedPeerUid;
  notificationsEnabledRef.current = vaultConfig.notificationsEnabled;

  // Step-by-step Android Back button / gesture stack (lowest priority first)
  useBackHandler(Boolean(selfUser) && activeTab !== 'chats', () => setActiveTab('chats'));
  useBackHandler(Boolean(selfUser) && showSearchBar, () => {
    setShowSearchBar(false);
    setSearchQuery('');
  });
  useBackHandler(Boolean(selfUser) && Boolean(selectedPeerUid), () => setSelectedPeerUid(null));
  useBackHandler(Boolean(selfUser) && Boolean(selectedGroupId), () => setSelectedGroupId(null));
  useBackHandler(Boolean(selfUser) && showCreateGroup, () => setShowCreateGroup(false));
  useBackHandler(Boolean(selfUser) && Boolean(unlockTargetPeerUid), () =>
    setUnlockTargetPeerUid(null)
  );
  useBackHandler(Boolean(selfUser) && showHubPinSetup, () =>
    setShowHubPinSetup(false)
  );
  useBackHandler(showPlayStoreKit, () => setShowPlayStoreKit(false));
  useBackHandler(Boolean(legalModal), () => setLegalModal(null));

  const MAIN_TABS: readonly MainTab[] = ['chats', 'updates', 'friends', 'calls'];

  const handleTabTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length !== 1) {
      tabSwipeRef.current = null;
      return;
    }
    const target = e.target as HTMLElement | null;
    if (
      target?.closest('[data-no-tab-swipe="true"], input, textarea, select')
    ) {
      tabSwipeRef.current = null;
      return;
    }
    const touch = e.touches[0];
    const vw = typeof window !== 'undefined' ? window.innerWidth : 400;
    // Leave 20px screen edges for Android system edge-back gesture
    if (touch.clientX < 20 || touch.clientX > vw - 20) {
      tabSwipeRef.current = null;
      return;
    }
    tabSwipeRef.current = {
      startX: touch.clientX,
      startY: touch.clientY,
      startTime: Date.now(),
      axis: 'none',
    };
  };

  const handleTabTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    const state = tabSwipeRef.current;
    if (!state || e.touches.length !== 1) return;
    const touch = e.touches[0];
    const dx = touch.clientX - state.startX;
    const dy = touch.clientY - state.startY;

    if (state.axis === 'none') {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
      if (Math.abs(dy) >= Math.abs(dx) * 0.95) {
        state.axis = 'y';
        setTabSwipeX(0);
        return;
      }
      state.axis = 'x';
    }

    if (state.axis !== 'x') return;

    const currentIdx = MAIN_TABS.indexOf(activeTab);
    const atStart = currentIdx === 0 && dx > 0;
    const atEnd = currentIdx === MAIN_TABS.length - 1 && dx < 0;
    const damped = (atStart || atEnd ? dx * 0.2 : dx * 0.45);
    setTabSwipeX(Math.max(-56, Math.min(56, damped)));
  };

  const handleTabTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    const state = tabSwipeRef.current;
    tabSwipeRef.current = null;
    setTabSwipeX(0);
    if (!state || state.axis !== 'x') return;

    const touch = e.changedTouches[0];
    if (!touch) return;
    const dx = touch.clientX - state.startX;
    const elapsed = Date.now() - state.startTime;
    const shouldSwitch = Math.abs(dx) > 48 || (Math.abs(dx) > 26 && elapsed < 260);
    if (!shouldSwitch) return;

    const currentIdx = MAIN_TABS.indexOf(activeTab);
    if (dx < 0 && currentIdx < MAIN_TABS.length - 1) {
      setActiveTab(MAIN_TABS[currentIdx + 1]);
    } else if (dx > 0 && currentIdx > 0) {
      setActiveTab(MAIN_TABS[currentIdx - 1]);
    }
  };

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    setTimeout(() => {
      setToastMsg((curr) => (curr === msg ? '' : curr));
    }, 3200);
  }, []);

  const showToastRef = useRef(showToast);
  showToastRef.current = showToast;
  const selfAuthUid = selfUser?.authUid || '';

  const fireNotification = useCallback((title: string, body: string) => {
    if (!notificationsEnabledRef.current) return;
    showNativeNotification(title, body);
    try {
      if (
        typeof Notification !== 'undefined' &&
        Notification.permission === 'granted' &&
        document.visibilityState !== 'visible'
      ) {
        new Notification(title, { body });
      }
    } catch {
      // Ignore browser notification errors in restricted WebViews
    }
  }, []);

  const fireNotificationRef = useRef(fireNotification);
  fireNotificationRef.current = fireNotification;

  const handleUpdateVault = useCallback(
    (next: VaultConfig) => {
      setVaultConfig(next);
      saveVaultConfig(next);
      if (next.notificationsEnabled && !vaultConfig.notificationsEnabled) {
        void requestNativeNotificationPermission();
        try {
          if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
            void Notification.requestPermission();
          }
        } catch {
          // ignore
        }
      }
    },
    [vaultConfig.notificationsEnabled]
  );

  // Sync Android FLAG_SECURE anti-screenshot guard
  useEffect(() => {
    setNativeSecureScreen(vaultConfig.antiScreenshot);
  }, [vaultConfig.antiScreenshot]);

  // Ask notification permission once on sign-in if enabled
  useEffect(() => {
    if (selfAuthUid && vaultConfig.notificationsEnabled) {
      void requestNativeNotificationPermission();
    }
  }, [selfAuthUid, vaultConfig.notificationsEnabled]);

  // Theme sync
  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      localStorage.setItem('cz_theme', darkMode ? 'dark' : 'light');
    } catch {
      // ignore
    }
  }, [darkMode]);

  const handleChangeWallpaper = (w: ChatWallpaper) => {
    setWallpaper(w);
    try {
      localStorage.setItem('cz_wallpaper', w);
    } catch {
      // ignore
    }
  };

  const readCachedSelfUser = (uid: string, email?: string | null): SelfUser | null => {
    try {
      const raw = localStorage.getItem(`cz_self_cache_${uid}`);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as SelfUser;
      const normalizedEmail = (email || '').trim().toLowerCase();
      if (
        parsed?.authUid === uid &&
        parsed?.uid &&
        (!normalizedEmail || parsed.email?.toLowerCase() === normalizedEmail)
      ) {
        return parsed;
      }
    } catch {
      // ignore
    }
    return null;
  };

  const writeCachedSelfUser = (profile: SelfUser | null, uid?: string) => {
    try {
      if (profile) {
        localStorage.setItem(`cz_self_cache_${profile.authUid}`, JSON.stringify(profile));
      } else if (uid) {
        localStorage.removeItem(`cz_self_cache_${uid}`);
      }
    } catch {
      // ignore
    }
  };

  const syncAuthenticatedUser = useCallback(async (fbUser: import('firebase/auth').User | null) => {
    const auth = firebaseAuth;
    if (!auth) {
      setBooting(false);
      return;
    }
    if (!fbUser) {
      setSelfUser(null);
      setFriendReqDocs([]);
      setBlockDocs([]);
      setConvDocs([]);
      setPrefDocs([]);
      setCallDocs([]);
      setProfileMap(new Map());
      setMessages([]);
      setStatuses([]);
      knownReqIdsRef.current = null;
      knownLastMsgIdsRef.current = new Map();
      convInitDoneRef.current = false;
      setBooting(false);
      return;
    }

    if (!fbUser.emailVerified || !fbUser.email) {
      setAuthError('A verified Google / Gmail account is required.');
      writeCachedSelfUser(null, fbUser.uid);
      await signOut(auth).catch(() => {});
      setSelfUser(null);
      setBooting(false);
      return;
    }

    const cached = readCachedSelfUser(fbUser.uid, fbUser.email);
    if (cached) {
      setAuthError('');
      setSelfUser(cached);
      setBooting(false);
    }

    try {
      setAuthError('');
      const profile = await ensureUserAccount(fbUser);
      writeCachedSelfUser(profile);
      setSelfUser(profile);
    } catch (err) {
      if (!cached) {
        setAuthError(
          err instanceof Error
            ? err.message
            : 'Unable to load your CZ Chat account.'
        );
        setSelfUser(null);
      }
    } finally {
      setBooting(false);
    }
  }, []);

  // Firebase Auth listener + redirect result + instant cached profile boot
  useEffect(() => {
    const auth = firebaseAuth;
    if (!auth || !firestoreDb) {
      setBooting(false);
      return;
    }

    if (!isNativeAndroidAuthAvailable()) {
      void getRedirectResult(auth).catch((err: unknown) => {
        if (err instanceof Error && err.message) {
          setAuthError(err.message);
        }
      });
    }

    const unsub = onAuthStateChanged(auth, (fbUser) => {
      void syncAuthenticatedUser(fbUser);
    });

    return () => unsub();
  }, [syncAuthenticatedUser]);

  // Presence heartbeat on visibility & unload (suppressed in Ghost Mode)
  useEffect(() => {
    if (!selfUser) return;
    if (vaultConfig.ghostMode) {
      void setPresence(selfUser, false);
      return;
    }
    const handleVis = () => {
      void setPresence(selfUser, document.visibilityState === 'visible');
    };
    const handleUnload = () => {
      void setPresence(selfUser, false);
    };
    void setPresence(selfUser, document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', handleVis);
    window.addEventListener('beforeunload', handleUnload);
    return () => {
      document.removeEventListener('visibilitychange', handleVis);
      window.removeEventListener('beforeunload', handleUnload);
    };
  }, [selfUser, vaultConfig.ghostMode]);

  // Firestore real-time listeners: friend_requests, blocks, conversations, preferences, calls
  useEffect(() => {
    if (!selfAuthUid || !firestoreDb) return;
    const db = firestoreDb;
    const myAuthUid = selfAuthUid;

    // 1. Friend Requests (sent & received)
    let sentReqs: RawFriendRequest[] = [];
    let recvReqs: RawFriendRequest[] = [];
    const syncReqs = () => {
      const merged = new Map<string, RawFriendRequest>();
      for (const r of [...sentReqs, ...recvReqs]) {
        merged.set(r.id, r);
      }
      const list = Array.from(merged.values());
      setFriendReqDocs(list);

      // Notify on new incoming pending requests after initial snapshot
      const incomingPending = list.filter(
        (r) => r.receiverUid === myAuthUid && r.status === 'pending'
      );
      if (knownReqIdsRef.current === null) {
        knownReqIdsRef.current = new Set(incomingPending.map((r) => r.id));
      } else {
        for (const req of incomingPending) {
          if (!knownReqIdsRef.current.has(req.id)) {
            knownReqIdsRef.current.add(req.id);
            showToastRef.current(`New friend request from ${req.senderCzUid} — check Friends`);
          }
        }
        knownReqIdsRef.current = new Set(incomingPending.map((r) => r.id));
      }
    };

    const unsubSentReq = onSnapshot(
      query(collection(db, 'friend_requests'), where('senderUid', '==', myAuthUid)),
      (snap) => {
        sentReqs = snap.docs.map((d) => {
          const r = d.data();
          return {
            id: d.id,
            senderUid: String(r.senderUid || ''),
            receiverUid: String(r.receiverUid || ''),
            senderCzUid: String(r.senderCzUid || ''),
            receiverCzUid: String(r.receiverCzUid || ''),
            status: (r.status as RawFriendRequest['status']) || 'pending',
            createdAt: tsToMillis(r.createdAt),
            updatedAt: tsToMillis(r.updatedAt),
          };
        });
        syncReqs();
      },
      (err) => {
        if (!firebaseAuth?.currentUser) return;
        handleFirestoreError(err, OperationType.LIST, 'friend_requests');
      }
    );

    const unsubRecvReq = onSnapshot(
      query(collection(db, 'friend_requests'), where('receiverUid', '==', myAuthUid)),
      (snap) => {
        recvReqs = snap.docs.map((d) => {
          const r = d.data();
          return {
            id: d.id,
            senderUid: String(r.senderUid || ''),
            receiverUid: String(r.receiverUid || ''),
            senderCzUid: String(r.senderCzUid || ''),
            receiverCzUid: String(r.receiverCzUid || ''),
            status: (r.status as RawFriendRequest['status']) || 'pending',
            createdAt: tsToMillis(r.createdAt),
            updatedAt: tsToMillis(r.updatedAt),
          };
        });
        syncReqs();
      },
      (err) => {
        if (!firebaseAuth?.currentUser) return;
        handleFirestoreError(err, OperationType.LIST, 'friend_requests');
      }
    );

    // 2. Blocks (blocker & blocked)
    let blockerDocs: RawBlock[] = [];
    let blockedByDocs: RawBlock[] = [];
    const syncBlocks = () => {
      const merged = new Map<string, RawBlock>();
      for (const b of [...blockerDocs, ...blockedByDocs]) {
        merged.set(b.id, b);
      }
      setBlockDocs(Array.from(merged.values()));
    };

    const unsubBlocker = onSnapshot(
      query(collection(db, 'blocks'), where('blockerUid', '==', myAuthUid)),
      (snap) => {
        blockerDocs = snap.docs.map((d) => {
          const r = d.data();
          return {
            id: d.id,
            blockerUid: String(r.blockerUid || ''),
            blockedUid: String(r.blockedUid || ''),
            blockerCzUid: String(r.blockerCzUid || ''),
            blockedCzUid: String(r.blockedCzUid || ''),
            createdAt: tsToMillis(r.createdAt),
          };
        });
        syncBlocks();
      },
      (err) => {
        if (!firebaseAuth?.currentUser) return;
        handleFirestoreError(err, OperationType.LIST, 'blocks');
      }
    );

    const unsubBlocked = onSnapshot(
      query(collection(db, 'blocks'), where('blockedUid', '==', myAuthUid)),
      (snap) => {
        blockedByDocs = snap.docs.map((d) => {
          const r = d.data();
          return {
            id: d.id,
            blockerUid: String(r.blockerUid || ''),
            blockedUid: String(r.blockedUid || ''),
            blockerCzUid: String(r.blockerCzUid || ''),
            blockedCzUid: String(r.blockedCzUid || ''),
            createdAt: tsToMillis(r.createdAt),
          };
        });
        syncBlocks();
      },
      (err) => {
        if (!firebaseAuth?.currentUser) return;
        handleFirestoreError(err, OperationType.LIST, 'blocks');
      }
    );

    // 3. Conversations (userA & userB)
    let convA: RawConversation[] = [];
    let convB: RawConversation[] = [];
    const syncConvs = () => {
      const merged = new Map<string, RawConversation>();
      for (const c of [...convA, ...convB]) {
        merged.set(c.id, c);
      }
      const list = Array.from(merged.values());
      setConvDocs(list);

      if (!convInitDoneRef.current) {
        for (const c of list) {
          knownLastMsgIdsRef.current.set(c.id, c.lastMessageId);
        }
        convInitDoneRef.current = true;
      } else {
        for (const c of list) {
          const prevId = knownLastMsgIdsRef.current.get(c.id);
          if (c.lastMessageId && c.lastMessageId !== prevId) {
            knownLastMsgIdsRef.current.set(c.id, c.lastMessageId);
            const peerCzUid = c.userA === myAuthUid ? c.userBCzUid : c.userACzUid;
            if (
              c.lastMessageSenderUid !== myAuthUid &&
              !c.lastMessageDeleted &&
              selectedPeerRef.current !== peerCzUid
            ) {
              showToastRef.current(`${peerCzUid}: ${c.lastMessageText}`);
              fireNotificationRef.current(`CZ Chat · ${peerCzUid}`, c.lastMessageText);
            }
          }
        }
      }
    };

    const mapConvDoc = (id: string, r: Record<string, unknown>): RawConversation => ({
      id,
      userA: String(r.userA || ''),
      userB: String(r.userB || ''),
      userACzUid: String(r.userACzUid || ''),
      userBCzUid: String(r.userBCzUid || ''),
      typingA: Boolean(r.typingA),
      typingB: Boolean(r.typingB),
      lastMessageId: String(r.lastMessageId || ''),
      lastMessageText: String(r.lastMessageText || ''),
      lastMessageType: (r.lastMessageType as RawConversation['lastMessageType']) || 'none',
      lastMessageSenderUid: String(r.lastMessageSenderUid || ''),
      lastMessageStatus: (r.lastMessageStatus as RawConversation['lastMessageStatus']) || 'sent',
      lastMessageDeleted: Boolean(r.lastMessageDeleted),
      disappearSec: Number(r.disappearSec || 0),
      vanishMode: Boolean(r.vanishMode),
      clearedBothAt: Number(r.clearedBothAt || 0),
      streakCount: Number(r.streakCount || 0),
      streakDay: String(r.streakDay || ''),
      createdAt: tsToMillis(r.createdAt),
      updatedAt: tsToMillis(r.updatedAt),
    });

    const unsubConvA = onSnapshot(
      query(collection(db, 'conversations'), where('userA', '==', myAuthUid)),
      (snap) => {
        convA = snap.docs.map((d) => mapConvDoc(d.id, d.data()));
        syncConvs();
      },
      (err) => {
        if (!firebaseAuth?.currentUser) return;
        handleFirestoreError(err, OperationType.LIST, 'conversations');
      }
    );

    const unsubConvB = onSnapshot(
      query(collection(db, 'conversations'), where('userB', '==', myAuthUid)),
      (snap) => {
        convB = snap.docs.map((d) => mapConvDoc(d.id, d.data()));
        syncConvs();
      },
      (err) => {
        if (!firebaseAuth?.currentUser) return;
        handleFirestoreError(err, OperationType.LIST, 'conversations');
      }
    );

    // 4. Chat Preferences
    const unsubPrefs = onSnapshot(
      query(collection(db, 'chat_preferences'), where('userUid', '==', myAuthUid)),
      (snap) => {
        setPrefDocs(
          snap.docs.map((d) => {
            const r = d.data();
            return {
              id: d.id,
              userUid: String(r.userUid || ''),
              peerUid: String(r.peerUid || ''),
              pinned: Boolean(r.pinned),
              muted: Boolean(r.muted),
              archived: Boolean(r.archived),
              clearedAt: Number(r.clearedAt || 0),
            };
          })
        );
      },
      (err) => {
        if (!firebaseAuth?.currentUser) return;
        handleFirestoreError(err, OperationType.LIST, 'chat_preferences');
      }
    );

    // 5. Calls (caller & callee)
    let callerCalls: Array<Record<string, unknown>> = [];
    let calleeCalls: Array<Record<string, unknown>> = [];
    const syncCalls = () => {
      const merged = new Map<string, Record<string, unknown>>();
      for (const c of [...callerCalls, ...calleeCalls]) {
        merged.set(String(c.id), c);
      }
      setCallDocs(Array.from(merged.values()));
    };

    const unsubCallerCalls = onSnapshot(
      query(collection(db, 'calls'), where('callerUid', '==', myAuthUid)),
      (snap) => {
        callerCalls = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        syncCalls();
      },
      (err) => {
        if (!firebaseAuth?.currentUser) return;
        handleFirestoreError(err, OperationType.LIST, 'calls');
      }
    );

    const unsubCalleeCalls = onSnapshot(
      query(collection(db, 'calls'), where('calleeUid', '==', myAuthUid)),
      (snap) => {
        calleeCalls = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        syncCalls();
      },
      (err) => {
        if (!firebaseAuth?.currentUser) return;
        handleFirestoreError(err, OperationType.LIST, 'calls');
      }
    );

    // 6. Private UID-Only Groups
    const unsubGroups = onSnapshot(
      query(collection(db, 'groups'), where('memberUids', 'array-contains', myAuthUid)),
      (snap) => {
        const list: GroupChat[] = snap.docs
          .map((d) => {
            const r = d.data();
            return {
              id: d.id,
              name: String(r.name || 'Group'),
              description: String(r.description || ''),
              avatarColor: String(r.avatarColor || '#D4AF37'),
              adminUid: String(r.adminUid || ''),
              memberUids: Array.isArray(r.memberUids) ? (r.memberUids as string[]) : [],
              memberCzUids: Array.isArray(r.memberCzUids)
                ? (r.memberCzUids as string[])
                : [],
              lastMessageText: String(r.lastMessageText || ''),
              lastMessageSenderName: String(r.lastMessageSenderName || ''),
              createdAt: tsToMillis(r.createdAt),
              updatedAt: tsToMillis(r.updatedAt),
            };
          })
          .sort((a, b) => b.updatedAt - a.updatedAt);
        setGroups(list);
      },
      () => {
        // Non-fatal
      }
    );

    return () => {
      unsubSentReq();
      unsubRecvReq();
      unsubBlocker();
      unsubBlocked();
      unsubConvA();
      unsubConvB();
      unsubPrefs();
      unsubCallerCalls();
      unsubCalleeCalls();
      unsubGroups();
    };
  }, [selfAuthUid]);

  // Live profile subscriptions for all peer CZ-UIDs we interact with
  const knownPeerCzUidsKey = useMemo(() => {
    if (!selfUser) return '';
    const set = new Set<string>();
    for (const r of friendReqDocs) {
      const cz = r.senderUid === selfUser.authUid ? r.receiverCzUid : r.senderCzUid;
      if (cz) set.add(cz);
    }
    for (const b of blockDocs) {
      const cz = b.blockerUid === selfUser.authUid ? b.blockedCzUid : b.blockerCzUid;
      if (cz) set.add(cz);
    }
    for (const c of convDocs) {
      const cz = c.userA === selfUser.authUid ? c.userBCzUid : c.userACzUid;
      if (cz) set.add(cz);
    }
    for (const c of callDocs) {
      const cz =
        String(c.callerUid) === selfUser.authUid
          ? String(c.calleeCzUid || '')
          : String(c.callerCzUid || '');
      if (cz) set.add(cz);
    }
    return Array.from(set).sort().join(',');
  }, [selfUser, friendReqDocs, blockDocs, convDocs, callDocs]);

  useEffect(() => {
    if (!firestoreDb || !knownPeerCzUidsKey) return;
    const db = firestoreDb;
    const czList = knownPeerCzUidsKey.split(',').filter(Boolean).slice(0, 45);
    const unsubs: Unsubscribe[] = [];

    for (const czUid of czList) {
      const unsub = onSnapshot(
        doc(db, 'cz_uids', czUid),
        (snap) => {
          if (!snap.exists()) return;
          const user = mapCzDocToPublicUser(snap.data());
          setProfileMap((prev) => {
            const next = new Map(prev);
            next.set(user.authUid, user);
            return next;
          });
        },
        () => {
          // Non-fatal if profile doc temporarily unreadable
        }
      );
      unsubs.push(unsub);
    }

    return () => {
      unsubs.forEach((u) => u());
    };
  }, [knownPeerCzUidsKey]);

  // Derived collections
  const blockedByMeSet = useMemo(() => {
    const s = new Set<string>();
    if (!selfUser) return s;
    for (const b of blockDocs) {
      if (b.blockerUid === selfUser.authUid) s.add(b.blockedUid);
    }
    return s;
  }, [selfUser, blockDocs]);

  const blockedByPeerSet = useMemo(() => {
    const s = new Set<string>();
    if (!selfUser) return s;
    for (const b of blockDocs) {
      if (b.blockedUid === selfUser.authUid) s.add(b.blockerUid);
    }
    return s;
  }, [selfUser, blockDocs]);

  const friends: PublicUser[] = useMemo(() => {
    if (!selfUser) return [];
    const list: PublicUser[] = [];
    for (const r of friendReqDocs) {
      if (r.status !== 'accepted') continue;
      const isSender = r.senderUid === selfUser.authUid;
      const peerAuthUid = isSender ? r.receiverUid : r.senderUid;
      const peerCzUid = isSender ? r.receiverCzUid : r.senderCzUid;
      if (blockedByMeSet.has(peerAuthUid) || blockedByPeerSet.has(peerAuthUid)) {
        continue;
      }
      const p = profileMap.get(peerAuthUid) || fallbackPeer(peerAuthUid, peerCzUid);
      list.push(p);
    }
    return list.sort((a, b) => a.displayName.localeCompare(b.displayName));
  }, [selfUser, friendReqDocs, profileMap, blockedByMeSet, blockedByPeerSet]);

  const friendAuthSet = useMemo(
    () => new Set(friends.map((f) => f.authUid)),
    [friends]
  );

  const incomingRequests: FriendRequestItem[] = useMemo(() => {
    if (!selfUser) return [];
    return friendReqDocs
      .filter((r) => r.receiverUid === selfUser.authUid && r.status === 'pending')
      .map((r) => ({
        requestId: r.id,
        senderAuthUid: r.senderUid,
        receiverAuthUid: r.receiverUid,
        requestedAt: r.createdAt,
        user:
          profileMap.get(r.senderUid) ||
          fallbackPeer(r.senderUid, r.senderCzUid),
      }))
      .sort((a, b) => b.requestedAt - a.requestedAt);
  }, [selfUser, friendReqDocs, profileMap]);

  const outgoingRequests: FriendRequestItem[] = useMemo(() => {
    if (!selfUser) return [];
    return friendReqDocs
      .filter((r) => r.senderUid === selfUser.authUid && r.status === 'pending')
      .map((r) => ({
        requestId: r.id,
        senderAuthUid: r.senderUid,
        receiverAuthUid: r.receiverUid,
        requestedAt: r.createdAt,
        user:
          profileMap.get(r.receiverUid) ||
          fallbackPeer(r.receiverUid, r.receiverCzUid),
      }))
      .sort((a, b) => b.requestedAt - a.requestedAt);
  }, [selfUser, friendReqDocs, profileMap]);

  const blockedUsers: BlockedUserItem[] = useMemo(() => {
    if (!selfUser) return [];
    return blockDocs
      .filter((b) => b.blockerUid === selfUser.authUid)
      .map((b) => ({
        blockId: b.id,
        blockedAt: b.createdAt,
        user:
          profileMap.get(b.blockedUid) ||
          fallbackPeer(b.blockedUid, b.blockedCzUid),
      }))
      .sort((a, b) => b.blockedAt - a.blockedAt);
  }, [selfUser, blockDocs, profileMap]);

  const prefMap = useMemo(() => {
    const m = new Map<string, RawChatPref>();
    for (const p of prefDocs) {
      m.set(p.peerUid, p);
    }
    return m;
  }, [prefDocs]);

  const convMap = useMemo(() => {
    const m = new Map<string, RawConversation>();
    for (const c of convDocs) {
      m.set(c.id, c);
    }
    return m;
  }, [convDocs]);

  const typingPeers = useMemo(() => {
    const record: Record<string, boolean> = {};
    if (!selfUser) return record;
    for (const c of convDocs) {
      const isUserA = c.userA === selfUser.authUid;
      const peerCzUid = isUserA ? c.userBCzUid : c.userACzUid;
      record[peerCzUid] = isUserA ? c.typingB : c.typingA;
    }
    return record;
  }, [selfUser, convDocs]);

  const chats: ChatSummary[] = useMemo(() => {
    if (!selfUser) return [];
    const peerEntryMap = new Map<string, { authUid: string; czUid: string }>();
    for (const f of friends) {
      peerEntryMap.set(f.authUid, { authUid: f.authUid, czUid: f.uid });
    }
    for (const c of convDocs) {
      const isUserA = c.userA === selfUser.authUid;
      const peerAuthUid = isUserA ? c.userB : c.userA;
      const peerCzUid = isUserA ? c.userBCzUid : c.userACzUid;
      if (peerAuthUid) {
        peerEntryMap.set(peerAuthUid, { authUid: peerAuthUid, czUid: peerCzUid });
      }
    }

    const list: ChatSummary[] = [];
    for (const { authUid, czUid } of peerEntryMap.values()) {
      const convId = pairId(selfUser.authUid, authUid);
      const conv = convMap.get(convId);
      const pref = prefMap.get(authUid);
      const clearedAt = pref?.clearedAt || 0;
      const blockedByMe = blockedByMeSet.has(authUid);
      const blockedByPeer = blockedByPeerSet.has(authUid);
      const isFriend = friendAuthSet.has(authUid);
      const rawPeer = profileMap.get(authUid) || fallbackPeer(authUid, czUid);
      const peer: PublicUser = {
        ...rawPeer,
        isOnline: !blockedByMe && !blockedByPeer && Boolean(rawPeer.isOnline),
      };

      const clearedBothAt = conv?.clearedBothAt || 0;
      const effectiveClear = Math.max(clearedAt, clearedBothAt);

      const hasVisibleLast =
        conv && conv.lastMessageId && conv.updatedAt > effectiveClear;

      if (!isFriend && !hasVisibleLast) continue;

      const lastMessage = hasVisibleLast
        ? {
            id: conv.lastMessageId,
            senderUid:
              conv.lastMessageSenderUid === selfUser.authUid
                ? selfUser.uid
                : peer.uid,
            type: conv.lastMessageType,
            content: conv.lastMessageDeleted
              ? 'This message was deleted'
              : conv.lastMessageText,
            status: conv.lastMessageStatus,
            deletedForEveryone: conv.lastMessageDeleted,
            createdAt: conv.updatedAt,
          }
        : null;

      const isUnread =
        Boolean(lastMessage) &&
        conv!.lastMessageSenderUid !== selfUser.authUid &&
        conv!.lastMessageStatus !== 'read' &&
        !conv!.lastMessageDeleted;

      const isUserA = conv ? conv.userA === selfUser.authUid : false;

      list.push({
        convId,
        peer,
        isFriend,
        blockedByMe,
        blockedByPeer,
        pinned: Boolean(pref?.pinned),
        muted: Boolean(pref?.muted),
        archived: Boolean(pref?.archived),
        clearedAt,
        clearedBothAt,
        disappearSec: conv?.disappearSec || 0,
        vanishMode: Boolean(conv?.vanishMode),
        streakCount: conv?.streakCount || 0,
        streakDay: conv?.streakDay || '',
        isPeerTyping: conv ? (isUserA ? conv.typingB : conv.typingA) : false,
        unreadCount: isUnread ? 1 : 0,
        lastMessage,
        sortTime: lastMessage?.createdAt || conv?.createdAt || peer.lastSeen || 0,
      });
    }

    list.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return b.sortTime - a.sortTime;
    });
    return list;
  }, [
    selfUser,
    friends,
    convDocs,
    convMap,
    prefMap,
    blockedByMeSet,
    blockedByPeerSet,
    friendAuthSet,
    profileMap,
  ]);

  const calls: CallLogItem[] = useMemo(() => {
    if (!selfUser) return [];
    return mapCallDocsToLogs(selfUser.authUid, callDocs, profileMap);
  }, [selfUser, callDocs, profileMap]);

  const selectedChat = useMemo(() => {
    if (!selectedPeerUid || !selfUser) return null;
    const existing = chats.find((c) => c.peer.uid === selectedPeerUid);
    if (existing) return existing;
    const friend = friends.find((f) => f.uid === selectedPeerUid);
    if (!friend) return null;
    return {
      convId: pairId(selfUser.authUid, friend.authUid),
      peer: friend,
      isFriend: true,
      blockedByMe: blockedByMeSet.has(friend.authUid),
      blockedByPeer: blockedByPeerSet.has(friend.authUid),
      pinned: false,
      muted: false,
      archived: false,
      clearedAt: 0,
      clearedBothAt: 0,
      disappearSec: 0,
      vanishMode: false,
      streakCount: 0,
      streakDay: '',
      isPeerTyping: false,
      unreadCount: 0,
      lastMessage: null,
      sortTime: Date.now(),
    } satisfies ChatSummary;
  }, [selectedPeerUid, selfUser, chats, friends, blockedByMeSet, blockedByPeerSet]);

  const selectedGroup = useMemo(
    () => (selectedGroupId ? groups.find((g) => g.id === selectedGroupId) || null : null),
    [selectedGroupId, groups]
  );

  // Active conversation messages real-time listener (only when conversation doc exists!)
  const activeConvExists = selectedChat ? convMap.has(selectedChat.convId) : false;
  const activeConvId = selectedChat?.convId || '';
  const activeClearedAt = Math.max(
    selectedChat?.clearedAt || 0,
    selectedChat?.clearedBothAt || 0
  );
  const activeLastMsgId = selectedChat?.lastMessage?.id || '';

  useEffect(() => {
    if (!selfAuthUid || !firestoreDb || !activeConvId || !activeConvExists) {
      setMessages([]);
      return;
    }
    const db = firestoreDb;
    const q = query(
      collection(db, 'conversations', activeConvId, 'messages'),
      orderBy('createdAt', 'asc'),
      limit(150)
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        const nowMs = Date.now();
        const mapped: ChatMessage[] = snap.docs
          .map((d) => {
            const r = d.data();
            const deletedForUids = Array.isArray(r.deletedForUids)
              ? (r.deletedForUids as string[])
              : [];
            const starredByUids = Array.isArray(r.starredByUids)
              ? (r.starredByUids as string[])
              : [];
            const createdAt = tsToMillis(r.createdAt);
            const deletedForEveryone = Boolean(r.deletedForEveryone);
            return {
              id: d.id,
              conversationId: activeConvId,
              senderAuthUid: String(r.senderUid || ''),
              receiverAuthUid: String(r.receiverUid || ''),
              senderUid: String(r.senderCzUid || ''),
              receiverUid: String(r.receiverCzUid || ''),
              type: (r.type as ChatMessage['type']) || 'text',
              content: deletedForEveryone
                ? 'This message was deleted'
                : String(r.content || ''),
              mediaData: deletedForEveryone ? '' : String(r.mediaData || ''),
              meta: typeof r.meta === 'string' ? r.meta : '',
              expiresAt: Number(r.expiresAt || 0),
              replyToId: String(r.replyToId || ''),
              reactions: (r.reactions as Record<string, string>) || {},
              status: (r.status as ChatMessage['status']) || 'sent',
              deletedForEveryone,
              deletedForUids,
              starredByUids,
              starred: starredByUids.includes(selfAuthUid),
              createdAt,
            };
          })
          .filter(
            (m) =>
              !m.deletedForUids.includes(selfAuthUid) &&
              m.createdAt > activeClearedAt &&
              (!m.expiresAt || m.expiresAt > nowMs)
          );

        setMessages(mapped);
      },
      (err) => {
        if (!firebaseAuth?.currentUser) return;
        handleFirestoreError(
          err,
          OperationType.LIST,
          `conversations/${activeConvId}/messages`
        );
      }
    );

    return () => unsub();
  }, [selfAuthUid, activeConvId, activeConvExists, activeClearedAt]);

  // Periodic ticker for disappearing/vanish TTL cleanup & scheduled messages
  useEffect(() => {
    const id = window.setInterval(() => setNowTick(Date.now()), 5000);
    return () => clearInterval(id);
  }, []);

  const visibleMessages = useMemo(
    () => messages.filter((m) => !m.expiresAt || m.expiresAt > nowTick),
    [messages, nowTick]
  );

  // Load scheduled messages from localStorage on sign-in
  useEffect(() => {
    if (!selfAuthUid) {
      setScheduledMsgs([]);
      return;
    }
    try {
      const raw = localStorage.getItem(`cz_scheduled_${selfAuthUid}`);
      if (raw) {
        const parsed = JSON.parse(raw) as ScheduledMessageItem[];
        if (Array.isArray(parsed)) setScheduledMsgs(parsed);
      }
    } catch {
      // ignore
    }
  }, [selfAuthUid]);

  // Auto-deliver due scheduled messages
  useEffect(() => {
    if (!selfUser || scheduledMsgs.length === 0) return;
    const due = scheduledMsgs.filter((s) => s.sendAt <= nowTick);
    if (due.length === 0) return;

    const remaining = scheduledMsgs.filter((s) => s.sendAt > nowTick);
    setScheduledMsgs(remaining);
    try {
      localStorage.setItem(
        `cz_scheduled_${selfUser.authUid}`,
        JSON.stringify(remaining)
      );
    } catch {
      // ignore
    }

    for (const item of due) {
      const peer =
        friends.find((f) => f.authUid === item.peerAuthUid) ||
        profileMap.get(item.peerAuthUid);
      if (peer) {
        void sendChatMessage(selfUser, peer, {
          type: 'text',
          content: item.content,
        }).then(() => {
          showToast(`Scheduled message sent to ${item.peerName}`);
        });
      }
    }
  }, [nowTick, selfUser, scheduledMsgs, friends, profileMap, showToast]);

  // Mark incoming messages read outside the onSnapshot callback
  useEffect(() => {
    if (!selfAuthUid || !activeConvId || messages.length === 0) return;
    const hasUnread = messages.some(
      (m) => m.receiverAuthUid === selfAuthUid && m.status !== 'read'
    );
    if (!hasUnread) return;
    void markMessagesRead(selfAuthUid, activeConvId, messages, activeLastMsgId);
  }, [selfAuthUid, activeConvId, activeLastMsgId, messages]);

  // Statuses fetcher
  const friendAuthKey = useMemo(
    () => friends.map((f) => f.authUid).sort().join(','),
    [friends]
  );

  const refreshStatuses = useCallback(() => {
    if (!selfUser) return;
    const friendIds = friendAuthKey ? friendAuthKey.split(',') : [];
    void fetchAllStatuses(selfUser, friendIds).then((items) => {
      setStatuses(items);
    });
  }, [selfUser, friendAuthKey]);

  useEffect(() => {
    refreshStatuses();
  }, [refreshStatuses, activeTab]);

  // Ringtone & outgoing ringback synthesizer
  const stopRingtone = useCallback(() => {
    if (ringtoneTimerRef.current) {
      clearInterval(ringtoneTimerRef.current);
      ringtoneTimerRef.current = null;
    }
  }, []);

  const startRingtone = useCallback(
    (mode: 'incoming' | 'outgoing' = 'incoming') => {
      stopRingtone();
      const playBeep = () => {
        try {
          const AudioCtx =
            window.AudioContext ||
            (window as unknown as { webkitAudioContext: typeof AudioContext })
              .webkitAudioContext;
          const ctx = new AudioCtx();
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          if (mode === 'incoming') {
            osc.frequency.setValueAtTime(523.25, ctx.currentTime);
            osc.frequency.setValueAtTime(659.25, ctx.currentTime + 0.16);
            gain.gain.setValueAtTime(0.08, ctx.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.5);
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.start();
            osc.stop(ctx.currentTime + 0.52);
          } else {
            // Soft dual-tone ringback for caller
            osc.frequency.setValueAtTime(440, ctx.currentTime);
            gain.gain.setValueAtTime(0.035, ctx.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.65);
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.start();
            osc.stop(ctx.currentTime + 0.68);
          }
          setTimeout(() => void ctx.close(), 750);
        } catch {
          // AudioContext may require user gesture
        }
      };
      playBeep();
      ringtoneTimerRef.current = window.setInterval(
        playBeep,
        mode === 'incoming' ? 1800 : 2800
      );
    },
    [stopRingtone]
  );

  // WebRTC cleanup
  const cleanupCallMedia = useCallback(() => {
    stopRingtone();
    if (callTimeoutRef.current) {
      clearTimeout(callTimeoutRef.current);
      callTimeoutRef.current = null;
    }
    if (pcRef.current) {
      pcRef.current.onicecandidate = null;
      pcRef.current.ontrack = null;
      pcRef.current.onconnectionstatechange = null;
      pcRef.current.oniceconnectionstatechange = null;
      pcRef.current.close();
      pcRef.current = null;
    }
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((t) => t.stop());
    }
    pendingIceRef.current = [];
    localIceQueueRef.current = [];
    callSignalReadyRef.current = false;
    sentIceCountRef.current = 0;
    processedRemoteIceRef.current = 0;
    remoteDescAppliedRef.current = false;
    iceRestartedRef.current = false;
    setLocalStream(null);
    setRemoteStream(null);
    setMicMuted(false);
    setCameraOff(false);
    setCameraFacing('user');
    setActiveCall(null);
  }, [stopRingtone]);

  const flushLocalIceQueue = useCallback(
    async (callId: string, direction: 'incoming' | 'outgoing') => {
      if (!firestoreDb || !callSignalReadyRef.current) return;
      if (localIceQueueRef.current.length === 0) return;
      const batch = localIceQueueRef.current.splice(0, 45);
      const field =
        direction === 'outgoing' ? 'callerCandidates' : 'calleeCandidates';
      try {
        await updateDoc(doc(firestoreDb, 'calls', callId), {
          [field]: arrayUnion(...batch),
          updatedAt: serverTimestamp(),
        });
      } catch {
        // Ignore if call already terminated
      }
    },
    []
  );

  const markCallConnected = useCallback(() => {
    stopRingtone();
    if (callTimeoutRef.current) {
      clearTimeout(callTimeoutRef.current);
      callTimeoutRef.current = null;
    }
    setActiveCall((prev) => {
      if (!prev) return null;
      if (prev.phase === 'connected' && prev.startedAt) return prev;
      return {
        ...prev,
        phase: 'connected',
        startedAt: prev.startedAt || Date.now(),
        connectionNote: undefined,
      };
    });
  }, [stopRingtone]);

  const createPeerConnection = useCallback(
    (callId: string, direction: 'incoming' | 'outgoing') => {
      const pc = new RTCPeerConnection(RTC_CONFIG);
      const inboundStream = new MediaStream();
      setRemoteStream(inboundStream);

      pc.ontrack = (event) => {
        event.streams[0]?.getTracks().forEach((track) => {
          if (!inboundStream.getTracks().some((t) => t.id === track.id)) {
            inboundStream.addTrack(track);
          }
        });
        if (event.track && !inboundStream.getTracks().some((t) => t.id === event.track.id)) {
          inboundStream.addTrack(event.track);
        }
        setRemoteStream(new MediaStream(inboundStream.getTracks()));
        if (
          pc.iceConnectionState === 'connected' ||
          pc.iceConnectionState === 'completed' ||
          pc.connectionState === 'connected'
        ) {
          markCallConnected();
        }
      };

      pc.onicecandidate = (event) => {
        if (!event.candidate || !firestoreDb) return;
        if (sentIceCountRef.current >= 45) return;
        sentIceCountRef.current += 1;
        const c = event.candidate.toJSON();
        const plainCandidate: PlainIceCandidate = {
          candidate: c.candidate || '',
          sdpMid: c.sdpMid ?? null,
          sdpMLineIndex: c.sdpMLineIndex ?? null,
        };
        if (!callSignalReadyRef.current) {
          localIceQueueRef.current.push(plainCandidate);
          return;
        }
        const field =
          direction === 'outgoing' ? 'callerCandidates' : 'calleeCandidates';
        void updateDoc(doc(firestoreDb, 'calls', callId), {
          [field]: arrayUnion(plainCandidate),
          updatedAt: serverTimestamp(),
        }).catch(() => {});
      };

      const syncConnectionState = () => {
        const conn = pc.connectionState;
        const ice = pc.iceConnectionState;
        if (conn === 'connected' || ice === 'connected' || ice === 'completed') {
          markCallConnected();
        } else if (conn === 'failed' || ice === 'failed') {
          if (!iceRestartedRef.current && direction === 'outgoing') {
            iceRestartedRef.current = true;
            try {
              pc.restartIce();
            } catch {
              // ignore
            }
          } else {
            showToast('Call connection lost due to network restrictions.');
            cleanupCallMedia();
          }
        } else if (conn === 'closed') {
          cleanupCallMedia();
        }
      };

      pc.onconnectionstatechange = syncConnectionState;
      pc.oniceconnectionstatechange = syncConnectionState;

      pcRef.current = pc;
      return pc;
    },
    [markCallConnected, cleanupCallMedia, showToast]
  );

  // Detect incoming ringing calls from Firestore calls listener
  useEffect(() => {
    if (!selfUser) return;
    const now = Date.now();
    for (const c of callDocs) {
      const callId = String(c.id || '');
      if (
        String(c.calleeUid) === selfUser.authUid &&
        c.status === 'ringing' &&
        !handledIncomingCallIdsRef.current.has(callId)
      ) {
        const startedAt = tsToMillis(c.startedAt);
        if (now - startedAt > 60_000) continue; // Ignore stale ringing doc
        handledIncomingCallIdsRef.current.add(callId);

        if (activeCallRef.current) {
          void updateCallSession(callId, { status: 'declined', durationSec: 0 });
          continue;
        }

        const callerAuthUid = String(c.callerUid || '');
        const callerCzUid = String(c.callerCzUid || '');
        const callerPeer =
          profileMap.get(callerAuthUid) ||
          fallbackPeer(callerAuthUid, callerCzUid);
        const offerSdp = c.offerSdp as RTCSessionDescriptionInit | undefined;

        if (!offerSdp?.sdp) continue;
        pendingIceRef.current = Array.isArray(c.callerCandidates)
          ? (c.callerCandidates as RTCIceCandidateInit[])
          : [];
        processedRemoteIceRef.current = pendingIceRef.current.length;
        remoteDescAppliedRef.current = false;

        setActiveCall({
          callId,
          peer: callerPeer,
          callType: c.callType === 'video' ? 'video' : 'audio',
          direction: 'incoming',
          phase: 'ringing',
          pendingOfferSdp: offerSdp,
          signalingReady: true,
        });
        startRingtone('incoming');
        fireNotificationRef.current(
          c.callType === 'video' ? 'Incoming Video Call' : 'Incoming Voice Call',
          `${callerPeer.displayName} (${callerPeer.uid})`
        );
        break;
      }
    }
  }, [selfUser, callDocs, profileMap, startRingtone]);

  // Listen to active call document for answer SDP, remote ICE candidates, and hangup/decline
  const activeCallId = activeCall?.callId || '';
  const activeCallDirection = activeCall?.direction || 'outgoing';
  const activeCallSignalReady = Boolean(activeCall?.signalingReady);

  useEffect(() => {
    if (!activeCallId || !activeCallSignalReady || !firestoreDb) return;
    const unsub = onSnapshot(
      doc(firestoreDb, 'calls', activeCallId),
      async (snap) => {
        if (!snap.exists()) return;
        const data = snap.data();
        const status = String(data.status || '');

        if (status === 'declined' || status === 'ended' || status === 'missed') {
          cleanupCallMedia();
          showToast(
            status === 'declined'
              ? 'Call declined'
              : status === 'missed'
                ? 'No answer'
                : 'Call ended'
          );
          return;
        }

        const pc = pcRef.current;

        if (
          activeCallDirection === 'outgoing' &&
          status === 'answered' &&
          data.answerSdp &&
          (data.answerSdp as { sdp?: string }).sdp &&
          pc &&
          !remoteDescAppliedRef.current
        ) {
          stopRingtone();
          if (callTimeoutRef.current) {
            clearTimeout(callTimeoutRef.current);
            callTimeoutRef.current = null;
          }
          remoteDescAppliedRef.current = true;
          setActiveCall((prev) =>
            prev && prev.phase === 'ringing'
              ? { ...prev, phase: 'connecting', connectionNote: 'Connecting media...' }
              : prev
          );
          try {
            await pc.setRemoteDescription(
              new RTCSessionDescription(
                data.answerSdp as RTCSessionDescriptionInit
              )
            );
            const queued = pendingIceRef.current.splice(0);
            for (const c of queued) {
              try {
                await pc.addIceCandidate(new RTCIceCandidate(c));
              } catch {
                // Skip invalid or late ICE candidate without aborting call handshake
              }
            }
            if (
              pc.connectionState === 'connected' ||
              pc.iceConnectionState === 'connected' ||
              pc.iceConnectionState === 'completed'
            ) {
              markCallConnected();
            }
          } catch {
            remoteDescAppliedRef.current = false;
          }
        }

        const remoteArr =
          activeCallDirection === 'outgoing'
            ? (data.calleeCandidates as RTCIceCandidateInit[] | undefined)
            : (data.callerCandidates as RTCIceCandidateInit[] | undefined);

        if (Array.isArray(remoteArr) && remoteArr.length > processedRemoteIceRef.current) {
          const fresh = remoteArr.slice(processedRemoteIceRef.current);
          processedRemoteIceRef.current = remoteArr.length;
          for (const candidate of fresh) {
            if (pc && pc.remoteDescription) {
              try {
                await pc.addIceCandidate(new RTCIceCandidate(candidate));
              } catch {
                // Non-fatal ICE candidate error
              }
            } else {
              pendingIceRef.current.push(candidate);
            }
          }
        }
      },
      () => {
        // Non-fatal
      }
    );

    return () => unsub();
  }, [
    activeCallId,
    activeCallDirection,
    activeCallSignalReady,
    cleanupCallMedia,
    showToast,
    stopRingtone,
    markCallConnected,
  ]);

  // Start outgoing call
  const handleStartCall = useCallback(
    async (peer: PublicUser, callType: 'audio' | 'video') => {
      if (!selfUser || activeCallRef.current) return;
      if (!friendAuthSet.has(peer.authUid)) {
        showToast('Only accepted friends can start voice or video calls.');
        return;
      }
      const callId = crypto.randomUUID();
      handledIncomingCallIdsRef.current.add(callId);
      sentIceCountRef.current = 0;
      processedRemoteIceRef.current = 0;
      remoteDescAppliedRef.current = false;
      iceRestartedRef.current = false;
      callSignalReadyRef.current = false;
      pendingIceRef.current = [];
      localIceQueueRef.current = [];

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: true,
          video: callType === 'video' ? { facingMode: 'user' } : false,
        });
        setLocalStream(stream);
        setActiveCall({
          callId,
          peer,
          callType,
          direction: 'outgoing',
          phase: 'ringing',
          signalingReady: false,
        });
        startRingtone('outgoing');
        const pc = createPeerConnection(callId, 'outgoing');
        stream.getTracks().forEach((track) => pc.addTrack(track, stream));
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        const initialIce = localIceQueueRef.current.splice(0, 45);
        await createCallSession(selfUser, peer, callId, callType, offer, initialIce);
        callSignalReadyRef.current = true;
        setActiveCall((prev) =>
          prev && prev.callId === callId ? { ...prev, signalingReady: true } : prev
        );
        await flushLocalIceQueue(callId, 'outgoing');

        callTimeoutRef.current = window.setTimeout(() => {
          const curr = activeCallRef.current;
          if (curr && curr.callId === callId && curr.phase === 'ringing') {
            void updateCallSession(callId, { status: 'missed', durationSec: 0 });
            cleanupCallMedia();
            showToast('No answer');
          }
        }, 45_000);
      } catch (err) {
        cleanupCallMedia();
        showToast(
          err instanceof Error && err.message.includes('Permission')
            ? 'Microphone/Camera permission required to make a call.'
            : 'Unable to start call. Check mic/camera permissions.'
        );
      }
    },
    [
      selfUser,
      friendAuthSet,
      createPeerConnection,
      cleanupCallMedia,
      showToast,
      startRingtone,
      flushLocalIceQueue,
    ]
  );

  const handleAcceptCall = useCallback(async () => {
    const call = activeCallRef.current;
    if (!call || !call.pendingOfferSdp) return;
    stopRingtone();
    callSignalReadyRef.current = false;
    localIceQueueRef.current = [];
    iceRestartedRef.current = false;
    setActiveCall((prev) =>
      prev
        ? { ...prev, phase: 'connecting', connectionNote: 'Connecting media...' }
        : null
    );
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: call.callType === 'video' ? { facingMode: 'user' } : false,
      });
      setLocalStream(stream);
      const pc = createPeerConnection(call.callId, 'incoming');
      stream.getTracks().forEach((track) => pc.addTrack(track, stream));
      await pc.setRemoteDescription(new RTCSessionDescription(call.pendingOfferSdp));
      remoteDescAppliedRef.current = true;
      const queued = pendingIceRef.current.splice(0);
      for (const candidate of queued) {
        try {
          await pc.addIceCandidate(new RTCIceCandidate(candidate));
        } catch {
          // Skip invalid candidate
        }
      }
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await updateCallSession(
        call.callId,
        {
          status: 'answered',
          answerSdp: { type: answer.type || 'answer', sdp: answer.sdp || '' },
        },
        true
      );
      callSignalReadyRef.current = true;
      await flushLocalIceQueue(call.callId, 'incoming');

      if (
        pc.connectionState === 'connected' ||
        pc.iceConnectionState === 'connected' ||
        pc.iceConnectionState === 'completed'
      ) {
        markCallConnected();
      }
    } catch {
      await updateCallSession(call.callId, {
        status: 'declined',
        durationSec: 0,
      });
      cleanupCallMedia();
      showToast('Could not connect call. Check mic/camera permissions and network.');
    }
  }, [
    createPeerConnection,
    stopRingtone,
    cleanupCallMedia,
    showToast,
    flushLocalIceQueue,
    markCallConnected,
  ]);

  const handleRejectCall = useCallback(() => {
    const call = activeCallRef.current;
    if (!call) return;
    void updateCallSession(call.callId, {
      status: 'declined',
      durationSec: 0,
    });
    cleanupCallMedia();
  }, [cleanupCallMedia]);

  const handleEndCall = useCallback(() => {
    const call = activeCallRef.current;
    if (!call) return;
    const durationSec = call.startedAt
      ? Math.max(0, Math.floor((Date.now() - call.startedAt) / 1000))
      : 0;
    const nextStatus =
      call.phase === 'ringing' && call.direction === 'outgoing'
        ? 'missed'
        : 'ended';
    void updateCallSession(call.callId, {
      status: nextStatus,
      durationSec,
    });
    cleanupCallMedia();
  }, [cleanupCallMedia]);

  const handleToggleMic = () => {
    if (!localStreamRef.current) return;
    const nextMuted = !micMuted;
    localStreamRef.current.getAudioTracks().forEach((t) => {
      t.enabled = !nextMuted;
    });
    setMicMuted(nextMuted);
  };

  const handleToggleCamera = () => {
    if (!localStreamRef.current) return;
    const nextOff = !cameraOff;
    localStreamRef.current.getVideoTracks().forEach((t) => {
      t.enabled = !nextOff;
    });
    setCameraOff(nextOff);
  };

  const handleSwitchCamera = async () => {
    const stream = localStreamRef.current;
    const pc = pcRef.current;
    if (!stream || !pc) return;
    const nextFacing = cameraFacing === 'user' ? 'environment' : 'user';
    try {
      const nextVideoStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: nextFacing } },
      });
      const nextTrack = nextVideoStream.getVideoTracks()[0];
      if (!nextTrack) return;
      const oldTrack = stream.getVideoTracks()[0];
      const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
      if (sender) {
        await sender.replaceTrack(nextTrack);
      }
      if (oldTrack) {
        stream.removeTrack(oldTrack);
        oldTrack.stop();
      }
      stream.addTrack(nextTrack);
      nextTrack.enabled = !cameraOff;
      setLocalStream(new MediaStream(stream.getTracks()));
      setCameraFacing(nextFacing);
    } catch {
      showToast('Unable to switch camera on this device.');
    }
  };

  const handleOpenChat = (peer: PublicUser) => {
    setActiveTab('chats');
    setSelectedGroupId(null);
    if (vaultConfig.enabled && vaultConfig.lockedPeerUids.includes(peer.uid)) {
      setUnlockTargetPeerUid(peer.uid);
      return;
    }
    setSelectedPeerUid(peer.uid);
  };

  const handleLaunchChatToolFromHub = (tool: ChatHubTool) => {
    setShowFeaturesHub(false);
    const unlockedChat = chats.find(
      (c) => !vaultConfig.enabled || !vaultConfig.lockedPeerUids.includes(c.peer.uid)
    );
    const targetPeer =
      selectedChat?.peer ||
      unlockedChat?.peer ||
      chats[0]?.peer ||
      friends[0] ||
      null;

    if (!targetPeer) {
      setShowAddFriend(true);
      showToast('Pehle ek friend add karein, phir yeh feature chat mein khulega');
      return;
    }

    setActiveTab('chats');
    setSelectedGroupId(null);
    if (vaultConfig.enabled && vaultConfig.lockedPeerUids.includes(targetPeer.uid)) {
      setUnlockTargetPeerUid(targetPeer.uid);
      showToast('Pehle locked chat ka PIN enter karein');
      return;
    }
    setSelectedPeerUid(targetPeer.uid);
    setPendingChatTool(tool);
  };

  const handleToggleLockChat = (peerUid: string) => {
    if (!vaultConfig.enabled) {
      setPendingLockPeerUid(peerUid);
      return;
    }
    const isLocked = vaultConfig.lockedPeerUids.includes(peerUid);
    const nextLocked = isLocked
      ? vaultConfig.lockedPeerUids.filter((u) => u !== peerUid)
      : [...vaultConfig.lockedPeerUids, peerUid];
    handleUpdateVault({ ...vaultConfig, lockedPeerUids: nextLocked });
    showToast(isLocked ? 'Chat unlocked from PIN vault' : 'Chat locked with PIN');
  };

  const handleScheduleMessageForPeer = (
    peer: PublicUser,
    content: string,
    sendAt: number
  ) => {
    if (!selfUser) return;
    const item: ScheduledMessageItem = {
      id: crypto.randomUUID(),
      peerAuthUid: peer.authUid,
      peerName: peer.displayName,
      content,
      sendAt,
    };
    const next = [...scheduledMsgs, item];
    setScheduledMsgs(next);
    try {
      localStorage.setItem(
        `cz_scheduled_${selfUser.authUid}`,
        JSON.stringify(next)
      );
    } catch {
      // ignore
    }
    showToast(`Message scheduled for ${peer.displayName}`);
  };

  const handleQuickRespondRequest = async (
    requestId: string,
    action: 'accept' | 'decline',
    peer?: PublicUser
  ) => {
    try {
      await respondFriendRequest(requestId, action);
      if (action === 'accept' && peer) {
        showToast(`${peer.displayName} added to your friends`);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Action failed.');
    }
  };

  const handleSendMessage = async (payload: {
    type: Exclude<ChatMessageType, 'system'>;
    content: string;
    mediaData?: string;
    meta?: string;
    replyToId?: string;
    disappearSec?: number;
    vanishMode?: boolean;
  }) => {
    if (!selfUser || !selectedChat) return;
    await sendChatMessage(selfUser, selectedChat.peer, payload);
  };

  const handleLogout = async () => {
    const prevUser = selfUser;
    cleanupCallMedia();
    setSelectedPeerUid(null);
    setSelectedGroupId(null);
    setGroups([]);
    setShowSettings(false);
    setSelfUser(null);
    if (prevUser) {
      void setPresence(prevUser, false);
    }
    signOutNativeGoogle(firebaseConfig);
    if (firebaseAuth) {
      await signOut(firebaseAuth);
    }
  };

  const handleDeleteAccount = async () => {
    if (!selfUser || !firebaseAuth?.currentUser) return;
    const currentUser = firebaseAuth.currentUser;
    try {
      localStorage.removeItem(`cz_self_cache_${selfUser.authUid}`);
    } catch {
      // ignore
    }
    await deleteMyAccountData(selfUser);
    try {
      await currentUser.delete();
    } catch (err: unknown) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: string }).code)
          : '';
      if (code === 'auth/requires-recent-login') {
        if (isNativeAndroidAuthAvailable()) {
          await reauthenticateWithNativeGoogle(currentUser, firebaseConfig);
        } else {
          await reauthenticateWithPopup(currentUser, googleProvider);
        }
        await currentUser.delete();
      } else {
        throw err;
      }
    }
    cleanupCallMedia();
    setSelectedPeerUid(null);
    setShowSettings(false);
    setLegalModal(null);
    setStandaloneLegal(null);
    setSelfUser(null);
  };

  const closeStandaloneLegal = () => {
    setStandaloneLegal(null);
    try {
      window.history.replaceState({}, '', '/');
    } catch {
      // ignore
    }
  };

  const switchStandaloneLegal = (docType: LegalDocType) => {
    setStandaloneLegal(docType);
    try {
      window.history.replaceState({}, '', `/${docType}`);
    } catch {
      // ignore
    }
  };

  const handleCopySelfUid = async () => {
    if (!selfUser) return;
    try {
      await navigator.clipboard.writeText(selfUser.uid);
      setUidCopied(true);
      setTimeout(() => setUidCopied(false), 1800);
    } catch {
      // ignore
    }
  };

  const filteredChats = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return chats.filter((c) => {
      if (decoyMode && vaultConfig.lockedPeerUids.includes(c.peer.uid)) return false;
      if (chatFilter === 'archived' && !c.archived) return false;
      if (chatFilter !== 'archived' && c.archived) return false;
      if (chatFilter === 'unread' && c.unreadCount === 0) return false;
      if (!q) return true;
      return (
        c.peer.displayName.toLowerCase().includes(q) ||
        c.peer.uid.toLowerCase().includes(q) ||
        (c.lastMessage?.content.toLowerCase().includes(q) ?? false)
      );
    });
  }, [chats, chatFilter, searchQuery, decoyMode, vaultConfig.lockedPeerUids]);

  const filteredGroups = useMemo(() => {
    if (chatFilter !== 'all') return [];
    const q = searchQuery.trim().toLowerCase();
    if (!q) return groups;
    return groups.filter(
      (g) =>
        g.name.toLowerCase().includes(q) ||
        g.lastMessageText.toLowerCase().includes(q)
    );
  }, [groups, chatFilter, searchQuery]);

  const totalUnread = useMemo(
    () =>
      chats.reduce(
        (acc, c) =>
          acc +
          (c.archived || (decoyMode && vaultConfig.lockedPeerUids.includes(c.peer.uid))
            ? 0
            : c.unreadCount),
        0
      ),
    [chats, decoyMode, vaultConfig.lockedPeerUids]
  );

  const onlineFriendsCount = useMemo(
    () => friends.filter((f) => f.isOnline).length,
    [friends]
  );

  if (standaloneLegal) {
    return (
      <MotionConfig reducedMotion="user">
        <LegalView
          docType={standaloneLegal}
          standalone
          isSignedIn={Boolean(selfUser)}
          userEmail={selfUser?.email}
          userUid={selfUser?.uid}
          onDeleteAccount={selfUser ? handleDeleteAccount : undefined}
          onClose={closeStandaloneLegal}
          onSwitchDoc={switchStandaloneLegal}
        />
      </MotionConfig>
    );
  }

  if (booting) {
    return (
      <MotionConfig reducedMotion="user">
        <div className="h-full w-full flex flex-col items-center justify-center bg-[#FAFAFA] dark:bg-[#070709] gap-4">
          <motion.div
            initial={{ scale: 0.88, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ duration: 0.32 }}
            className="rounded-3xl shadow-xl shadow-[#D4AF37]/20"
          >
            <CZLogo size={72} />
          </motion.div>
          <div className="text-center">
            <p className="text-base font-bold tracking-tight text-[#0B0B0E] dark:text-[#FAFAFA]">
              CZ Chat
            </p>
            <p className="text-xs font-medium text-[#57534E] dark:text-[#A1A1AA] mt-0.5">
              Connecting your private workspace...
            </p>
          </div>
        </div>
      </MotionConfig>
    );
  }

  if (!selfUser) {
    return (
      <MotionConfig reducedMotion="user">
        <OfflineIndicator />
        <AuthScreen
          externalError={authError}
          onRetrySync={() => {
            if (firebaseAuth?.currentUser) {
              return syncAuthenticatedUser(firebaseAuth.currentUser);
            }
            return Promise.resolve();
          }}
          onOpenLegal={(docType) => setLegalModal(docType)}
        />
        <AnimatePresence>
          {legalModal && (
            <LegalView
              docType={legalModal}
              onClose={() => setLegalModal(null)}
              onSwitchDoc={(docType) => setLegalModal(docType)}
            />
          )}
        </AnimatePresence>
      </MotionConfig>
    );
  }

  return (
    <MotionConfig reducedMotion="user">
      <div className="h-full w-full flex flex-col bg-[#F7F5F0] dark:bg-[#070709] overflow-hidden">
        <OfflineIndicator />

      {/* Main Responsive Split Container */}
      <div className="flex-1 flex overflow-hidden relative">
        {/* LEFT PANE: Sidebar / Mobile Fullscreen Tabs */}
        <aside
          className={`${
            selectedChat || selectedGroup ? 'hidden md:flex' : 'flex'
          } w-full md:w-[340px] lg:w-[390px] xl:w-[420px] shrink-0 flex-col bg-white dark:bg-[#101014] border-r border-neutral-200/90 dark:border-[#2A261C] relative h-full min-w-0`}
        >
          {/* Mobile + Sidebar Top App Bar */}
          <header className="h-[56px] px-2.5 sm:px-3.5 bg-white/95 dark:bg-[#101014]/95 backdrop-blur-md text-[#0B0B0E] dark:text-[#FAFAFA] flex items-center justify-between gap-1.5 sm:gap-2 shrink-0 border-b border-neutral-200/80 dark:border-[#2A261C]">
            <div className="flex items-center gap-2 sm:gap-2.5 min-w-0">
              <CZLogo size={32} className="shrink-0 rounded-xl shadow-xs" />
              <div className="min-w-0">
                <span className="text-[16px] sm:text-[17px] font-bold tracking-tight whitespace-nowrap block leading-none">
                  CZ Chat
                </span>
              </div>
            </div>

            <div className="flex items-center gap-0.5 sm:gap-1 shrink-0 text-[#57534E] dark:text-[#A1A1AA]">
              <button
                type="button"
                onClick={() => setShowFeaturesHub(true)}
                title="All Features & Tools"
                aria-label="All Features and Tools"
                className="min-h-[38px] px-2 sm:px-2.5 rounded-xl bg-[#FAF2D6] dark:bg-[#221C0D] border border-[#D4AF37]/40 text-[#9A6F07] dark:text-[#F3D578] hover:bg-[#F3E4B3] dark:hover:bg-[#2D2410] flex items-center justify-center gap-1 transition-colors cursor-pointer shrink-0"
              >
                <LayoutGrid className="w-4 h-4 shrink-0" />
                <span className="hidden min-[390px]:inline text-[11px] font-bold whitespace-nowrap">
                  Features
                </span>
              </button>
              <PWAInstallButton variant="icon" />
              <button
                type="button"
                onClick={() => setShowSearchBar((s) => !s)}
                aria-label="Search chats or friends"
                className="min-h-[44px] min-w-[36px] sm:min-w-[42px] flex items-center justify-center rounded-full hover:bg-neutral-100 dark:hover:bg-white/10 hover:text-[#0B0B0E] dark:hover:text-white transition-colors cursor-pointer"
              >
                <Search className="w-5 h-5" />
              </button>
              <button
                type="button"
                onClick={() => setShowAddFriend(true)}
                title="Add friend by UID"
                aria-label="Add friend by UID"
                className="min-h-[44px] min-w-[38px] sm:min-w-[44px] flex items-center justify-center rounded-full hover:bg-neutral-100 dark:hover:bg-white/10 hover:text-[#0B0B0E] dark:hover:text-white transition-colors cursor-pointer relative"
              >
                <UserPlus className="w-5 h-5" />
                {incomingRequests.length > 0 && (
                  <span className="absolute top-2.5 right-2 w-2 h-2 rounded-full bg-[#D4AF37] ring-2 ring-white dark:ring-[#101014]" />
                )}
              </button>
              <button
                type="button"
                onClick={() => setDarkMode((d) => !d)}
                aria-label="Toggle dark mode"
                className="min-h-[44px] min-w-[38px] sm:min-w-[44px] flex items-center justify-center rounded-full hover:bg-neutral-100 dark:hover:bg-white/10 hover:text-[#0B0B0E] dark:hover:text-white transition-colors cursor-pointer"
              >
                {darkMode ? <Sun className="w-5 h-5 text-[#F3D578]" /> : <Moon className="w-5 h-5" />}
              </button>
              <button
                type="button"
                onClick={() => setShowSettings(true)}
                aria-label="Open profile and settings"
                className="min-h-[44px] min-w-[38px] sm:min-w-[44px] flex items-center justify-center rounded-full hover:bg-neutral-100 dark:hover:bg-white/10 transition-colors cursor-pointer"
              >
                <Avatar
                  name={selfUser.displayName}
                  color={selfUser.avatarColor}
                  avatarUrl={selfUser.avatarUrl}
                  size="sm"
                />
              </button>
            </div>
          </header>

          {/* Search Bar (Collapsible) */}
          <AnimatePresence>
            {showSearchBar && (
              <motion.div
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: 'auto', opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                className="px-3 py-2 bg-white dark:bg-[#101014] border-b border-neutral-100 dark:border-neutral-800 flex items-center gap-2 overflow-hidden"
              >
                <div className="flex-1 relative">
                  <Search className="w-4 h-4 text-[#9A6F07] dark:text-[#E5C158] absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    autoFocus
                    placeholder="Search name, message, or CZ-UID..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="w-full min-h-[40px] pl-9 pr-8 rounded-xl bg-[#F4F2EC] dark:bg-[#17171D] text-sm text-[#0B0B0E] dark:text-[#FAFAFA] placeholder:text-[#78716C] focus:outline-none focus:ring-2 focus:ring-[#D4AF37]/50"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-[#78716C] cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Desktop Top Sub-Tabs with smooth layoutId underline */}
          <div className="hidden md:grid grid-cols-4 border-b border-neutral-200/80 dark:border-neutral-800 bg-[#FAF8F2] dark:bg-[#0B0B0E]">
            {(
              [
                { id: 'chats', label: 'Chats', count: totalUnread },
                { id: 'updates', label: 'Updates', count: 0 },
                {
                  id: 'friends',
                  label: 'Friends',
                  count: incomingRequests.length,
                },
                { id: 'calls', label: 'Calls', count: 0 },
              ] as const
            ).map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`relative min-h-[44px] text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                    active
                      ? 'text-[#9A6F07] dark:text-[#E5C158]'
                      : 'text-[#57534E] dark:text-[#A1A1AA] hover:text-[#0B0B0E] dark:hover:text-[#FAFAFA]'
                  }`}
                >
                  <span>{tab.label}</span>
                  {tab.count > 0 && (
                    <span className="px-1.5 py-0.5 text-[10px] rounded-full bg-[#D4AF37] text-[#09090B] font-bold font-mono-uid">
                      {tab.count}
                    </span>
                  )}
                  {active && (
                    <motion.span
                      layoutId="desktop-tab-underline"
                      transition={{ type: 'spring', stiffness: 450, damping: 34 }}
                      className="absolute bottom-0 left-3 right-3 h-0.5 rounded-full bg-[#9A6F07] dark:bg-[#D4AF37]"
                    />
                  )}
                </button>
              );
            })}
          </div>

          {/* Swipeable Tab Content (WhatsApp-style horizontal swipe between Chats / Updates / Friends / Calls) */}
          <div
            className="flex-1 flex flex-col min-h-0 overflow-hidden"
            onTouchStart={handleTabTouchStart}
            onTouchMove={handleTabTouchMove}
            onTouchEnd={handleTabTouchEnd}
            onTouchCancel={() => {
              tabSwipeRef.current = null;
              setTabSwipeX(0);
            }}
            style={{
              transform: tabSwipeX !== 0 ? `translate3d(${tabSwipeX}px, 0, 0)` : undefined,
              transition: tabSwipeX === 0 ? 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1)' : 'none',
            }}
          >
          {/* CHATS TAB CONTENT */}
          {activeTab === 'chats' && (
            <>
              {/* Filter Tabs + New Group + Self UID quick copy */}
              <div className="px-2.5 sm:px-3 py-2 flex flex-wrap items-center gap-1.5 border-b border-neutral-100 dark:border-neutral-800/80 bg-white dark:bg-[#101014]">
                {(
                  [
                    { id: 'all', label: 'All' },
                    { id: 'unread', label: 'Unread' },
                    { id: 'archived', label: 'Archived' },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setChatFilter(f.id)}
                    className={`min-h-[34px] px-2.5 sm:px-3 rounded-xl text-xs font-bold transition-all cursor-pointer whitespace-nowrap ${
                      chatFilter === f.id
                        ? 'bg-[#D4AF37] text-[#09090B] shadow-xs'
                        : 'bg-[#F4F2EC] dark:bg-[#17171D] text-[#57534E] dark:text-[#A1A1AA] hover:text-[#0B0B0E] dark:hover:text-[#FAFAFA]'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setShowCreateGroup(true)}
                  className="min-h-[34px] px-2.5 rounded-xl bg-[#FAF2D6] dark:bg-[#1E1A0F] border border-[#D4AF37]/30 text-[#9A6F07] dark:text-[#E5C158] text-xs font-bold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                >
                  <Users className="w-3.5 h-3.5" />
                  Group
                </button>
                {onlineFriendsCount > 0 && (
                  <span className="text-[11px] font-medium text-[#16A34A] dark:text-[#4ADE80] ml-0.5 whitespace-nowrap">
                    · {onlineFriendsCount} online
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => void handleCopySelfUid()}
                  className="ml-auto text-[11px] font-mono-uid text-[#57534E] dark:text-[#A1A1AA] hover:text-[#9A6F07] dark:hover:text-[#E5C158] flex items-center gap-1 cursor-pointer whitespace-nowrap"
                  title="Copy your CZ UID"
                >
                  <span>{selfUser.uid}</span>
                  {uidCopied ? (
                    <Check className="w-3 h-3 text-[#9A6F07] dark:text-[#E5C158]" />
                  ) : (
                    <Copy className="w-3 h-3" />
                  )}
                </button>
              </div>

              {/* Scrollable Chats List */}
              <div className="flex-1 overflow-y-auto scrollbar-thin pb-24 md:pb-6">
                {incomingRequests.length > 0 && (
                  <div className="border-b border-[#E7D49C]/80 dark:border-[#D4AF37]/25 bg-[#FAF5E4]/80 dark:bg-[#D4AF37]/10">
                    <div className="px-4 pt-3 pb-1 flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[#9A6F07] dark:text-[#E5C158]">
                        Friend Requests ({incomingRequests.length})
                      </span>
                      <button
                        type="button"
                        onClick={() => setActiveTab('friends')}
                        className="text-xs font-semibold text-[#9A6F07] dark:text-[#E5C158] hover:underline cursor-pointer"
                      >
                        Open Friends
                      </button>
                    </div>
                    {incomingRequests.map((req) => (
                      <div
                        key={req.requestId}
                        className="px-4 py-2.5 flex items-center justify-between gap-3"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <Avatar
                            name={req.user.displayName}
                            color={req.user.avatarColor}
                            avatarUrl={req.user.avatarUrl}
                            size="sm"
                          />
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-[#0B0B0E] dark:text-[#FAFAFA] truncate">
                              {req.user.displayName}
                            </p>
                            <p className="text-xs font-mono-uid text-[#57534E] dark:text-[#A1A1AA]">
                              {req.user.uid}
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() =>
                              void handleQuickRespondRequest(
                                req.requestId,
                                'accept',
                                req.user
                              )
                            }
                            className="min-h-[40px] px-3.5 rounded-xl bg-[#D4AF37] hover:bg-[#C19A24] text-[#09090B] text-xs font-bold flex items-center gap-1 cursor-pointer shadow-xs"
                          >
                            <Check className="w-3.5 h-3.5" />
                            Accept
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void handleQuickRespondRequest(
                                req.requestId,
                                'decline',
                                req.user
                              )
                            }
                            aria-label={`Decline ${req.user.displayName}`}
                            className="min-h-[40px] min-w-[40px] rounded-xl border border-neutral-300 dark:border-neutral-700 text-[#57534E] dark:text-[#A1A1AA] flex items-center justify-center cursor-pointer"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {/* UID-Only Groups List */}
                {filteredGroups.map((g) => {
                  const isSelGroup = selectedGroupId === g.id;
                  return (
                    <motion.button
                      key={`grp-${g.id}`}
                      type="button"
                      whileTap={{ scale: 0.99 }}
                      onClick={() => {
                        setSelectedPeerUid(null);
                        setSelectedGroupId(g.id);
                      }}
                      className={`w-full px-4 py-3 flex items-center gap-3.5 border-b border-neutral-100 dark:border-neutral-800/70 text-left transition-colors cursor-pointer ${
                        isSelGroup
                          ? 'bg-[#FAF3DC]/75 dark:bg-[#1E1A0F]'
                          : 'hover:bg-[#FAF8F2]/80 dark:hover:bg-[#17171D]/70'
                      }`}
                    >
                      <div
                        className="w-11 h-11 rounded-full flex items-center justify-center text-white font-bold shrink-0"
                        style={{ backgroundColor: g.avatarColor }}
                      >
                        <Users className="w-5 h-5" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <p className="text-[15px] font-semibold text-[#0B0B0E] dark:text-[#FAFAFA] truncate">
                            {g.name}
                          </p>
                          <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-[#FAF2D6] dark:bg-[#D4AF37]/20 text-[#9A6F07] dark:text-[#F3D578] shrink-0">
                            GROUP · {g.memberUids.length}
                          </span>
                        </div>
                        <p className="mt-0.5 text-[13px] text-[#57534E] dark:text-[#A1A1AA] truncate">
                          {g.lastMessageText
                            ? `${g.lastMessageSenderName}: ${g.lastMessageText}`
                            : 'UID-Only Private Group'}
                        </p>
                      </div>
                    </motion.button>
                  );
                })}

                {filteredChats.length === 0 && filteredGroups.length === 0 ? (
                  <div className="p-8 text-center space-y-4">
                    <div className="mx-auto flex items-center justify-center">
                      <CZLogo size={56} className="rounded-2xl shadow-md" />
                    </div>
                    <div>
                      <p className="text-sm font-semibold text-[#0B0B0E] dark:text-[#FAFAFA]">
                        {chatFilter === 'archived'
                          ? 'No archived chats'
                          : chatFilter === 'unread'
                            ? 'No unread messages'
                            : 'Start your first CZ Chat'}
                      </p>
                      <p className="mt-1 text-xs text-[#57534E] dark:text-[#A1A1AA]">
                        Share your UID ({selfUser.uid}) or search a friend&apos;s UID to add and chat.
                      </p>
                    </div>
                    {chatFilter === 'all' && (
                      <motion.button
                        type="button"
                        whileTap={{ scale: 0.96 }}
                        onClick={() => setShowAddFriend(true)}
                        className="min-h-[44px] px-5 rounded-xl bg-[#D4AF37] hover:bg-[#C19A24] text-[#09090B] text-sm font-bold inline-flex items-center gap-2 cursor-pointer shadow-md shadow-[#D4AF37]/20"
                      >
                        <UserPlus className="w-4 h-4" />
                        Add Friend by UID
                      </motion.button>
                    )}
                  </div>
                ) : (
                  filteredChats.map((chat) => {
                    const isSelected = selectedPeerUid === chat.peer.uid;
                    const isTyping = typingPeers[chat.peer.uid];
                    const lastMsg = chat.lastMessage;
                    const isMine = lastMsg?.senderUid === selfUser.uid;
                    const isChatLocked =
                      vaultConfig.enabled &&
                      vaultConfig.lockedPeerUids.includes(chat.peer.uid);

                    return (
                      <motion.button
                        key={chat.peer.uid}
                        type="button"
                        whileTap={{ scale: 0.99 }}
                        onClick={() => {
                          setSelectedGroupId(null);
                          if (isChatLocked) {
                            setUnlockTargetPeerUid(chat.peer.uid);
                          } else {
                            setSelectedPeerUid(chat.peer.uid);
                          }
                        }}
                        className={`w-full px-4 py-3 flex items-center gap-3.5 border-b border-neutral-100 dark:border-neutral-800/70 text-left transition-colors cursor-pointer ${
                          isSelected
                            ? 'bg-[#FAF3DC]/75 dark:bg-[#1E1A0F]'
                            : 'hover:bg-[#FAF8F2]/80 dark:hover:bg-[#17171D]/70'
                        }`}
                      >
                        <Avatar
                          name={chat.peer.displayName}
                          color={chat.peer.avatarColor}
                          avatarUrl={chat.peer.avatarUrl}
                          online={chat.peer.isOnline}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <p className="text-[15px] font-semibold text-[#0B0B0E] dark:text-[#FAFAFA] truncate">
                                {chat.peer.displayName}
                              </p>
                              {chat.streakCount > 0 && (
                                <span className="inline-flex items-center gap-0.5 text-[10px] font-bold text-[#9A6F07] dark:text-[#F3D578] shrink-0">
                                  <Flame className="w-3 h-3" />
                                  {chat.streakCount}
                                </span>
                              )}
                              {isChatLocked && (
                                <Lock className="w-3 h-3 text-[#9A6F07] dark:text-[#E5C158] shrink-0" />
                              )}
                            </div>
                            <span
                              className={`text-[11px] font-mono-uid shrink-0 ${
                                chat.unreadCount > 0
                                  ? 'text-[#9A6F07] dark:text-[#E5C158] font-semibold'
                                  : 'text-[#78716C] dark:text-[#A1A1AA]'
                              }`}
                            >
                              {lastMsg
                                ? formatChatTimestamp(lastMsg.createdAt)
                                : chat.peer.uid}
                            </span>
                          </div>

                          <div className="mt-0.5 flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1 min-w-0 flex-1 text-[13px] text-[#57534E] dark:text-[#A1A1AA]">
                              {isChatLocked ? (
                                <span className="italic text-xs">
                                  Locked chat · Tap to unlock with PIN
                                </span>
                              ) : isTyping ? (
                                <span className="text-[#9A6F07] dark:text-[#E5C158] font-semibold">
                                  typing...
                                </span>
                              ) : lastMsg ? (
                                <>
                                  {isMine && !lastMsg.deletedForEveryone && (
                                    <span className="shrink-0">
                                      {lastMsg.status === 'sent' && (
                                        <Check className="w-3.5 h-3.5" />
                                      )}
                                      {lastMsg.status === 'delivered' && (
                                        <CheckCheck className="w-3.5 h-3.5" />
                                      )}
                                      {lastMsg.status === 'read' && (
                                        <CheckCheck className="w-3.5 h-3.5 text-[#B8860B] dark:text-[#F3D578]" />
                                      )}
                                    </span>
                                  )}
                                  <span className="truncate">
                                    {lastMsg.content}
                                  </span>
                                </>
                              ) : (
                                <span className="truncate font-mono-uid text-xs">
                                  {chat.peer.uid} · Tap to chat
                                </span>
                              )}
                            </div>

                            <div className="flex items-center gap-1.5 shrink-0">
                              {chat.muted && (
                                <VolumeX className="w-3.5 h-3.5 text-[#78716C] dark:text-[#A1A1AA]" />
                              )}
                              {chat.pinned && (
                                <Pin className="w-3.5 h-3.5 text-[#9A6F07] dark:text-[#E5C158]" />
                              )}
                              {chat.archived && (
                                <Archive className="w-3.5 h-3.5 text-[#78716C] dark:text-[#A1A1AA]" />
                              )}
                              {chat.unreadCount > 0 && (
                                <span className="min-w-[20px] h-5 px-1.5 rounded-full bg-[#D4AF37] text-[#09090B] text-[11px] font-bold font-mono-uid flex items-center justify-center shadow-xs">
                                  {chat.unreadCount}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      </motion.button>
                    );
                  })
                )}
              </div>
            </>
          )}

          {activeTab === 'updates' && (
            <UpdatesTab
              selfUser={selfUser}
              statuses={statuses}
              ghostMode={vaultConfig.ghostMode}
              onRefresh={refreshStatuses}
            />
          )}

          {activeTab === 'friends' && (
            <FriendsTab
              selfUser={selfUser}
              friends={friends}
              incomingRequests={incomingRequests}
              outgoingRequests={outgoingRequests}
              blockedUsers={blockedUsers}
              searchQuery={searchQuery}
              onRefresh={() => {}}
              onOpenAddModal={() => setShowAddFriend(true)}
              onOpenChat={handleOpenChat}
              onStartCall={(peer, callType) => void handleStartCall(peer, callType)}
            />
          )}

          {activeTab === 'calls' && (
            <CallsTab
              calls={calls}
              friends={friends}
              onStartCall={(peer, callType) => void handleStartCall(peer, callType)}
            />
          )}
          </div>

          {/* Mobile Floating Action Button (New Chat / Add UID) */}
          {activeTab === 'chats' && (
            <motion.button
              type="button"
              whileTap={{ scale: 0.9 }}
              whileHover={{ scale: 1.04 }}
              onClick={() => setShowAddFriend(true)}
              aria-label="New chat or add friend"
              className="md:hidden fixed bottom-20 right-4 z-30 w-14 h-14 rounded-2xl bg-[#D4AF37] hover:bg-[#C19A24] text-[#09090B] shadow-xl shadow-[#D4AF37]/30 flex items-center justify-center cursor-pointer"
            >
              <MessageSquarePlus className="w-6 h-6" />
            </motion.button>
          )}

          {/* Mobile Fixed Bottom Navigation Bar */}
          <nav className="md:hidden fixed bottom-0 left-0 right-0 z-30 h-[58px] bg-white/95 dark:bg-[#101014]/95 backdrop-blur-md border-t border-neutral-200/80 dark:border-[#2A261C] grid grid-cols-4 items-center">
            {(
              [
                {
                  id: 'chats',
                  label: 'Chats',
                  icon: MessageCircle,
                  badge: totalUnread,
                },
                {
                  id: 'updates',
                  label: 'Updates',
                  icon: CircleDot,
                  badge: 0,
                },
                {
                  id: 'friends',
                  label: 'Friends',
                  icon: Users,
                  badge: incomingRequests.length,
                },
                {
                  id: 'calls',
                  label: 'Calls',
                  icon: Phone,
                  badge: 0,
                },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`h-full flex flex-col items-center justify-center relative cursor-pointer ${
                    active
                      ? 'text-[#9A6F07] dark:text-[#E5C158]'
                      : 'text-[#57534E] dark:text-[#A1A1AA]'
                  }`}
                >
                  <div className="px-4 py-1 rounded-full relative z-10">
                    {active && (
                      <motion.span
                        layoutId="mobile-nav-pill"
                        transition={{ type: 'spring', stiffness: 450, damping: 32 }}
                        className="absolute inset-0 rounded-full bg-[#FAF2D6] dark:bg-[#D4AF37]/20 -z-10"
                      />
                    )}
                    <Icon className="w-5 h-5" />
                    {item.badge > 0 && (
                      <span className="absolute -top-1 right-1 min-w-[16px] h-4 px-1 rounded-full bg-[#D4AF37] text-[#09090B] text-[10px] font-bold flex items-center justify-center">
                        {item.badge}
                      </span>
                    )}
                  </div>
                  <span className="text-[11px] font-semibold mt-0.5">
                    {item.label}
                  </span>
                </button>
              );
            })}
          </nav>
        </aside>

        {/* RIGHT PANE: Active Conversation, Group Chat, or Welcome Showcase */}
        <main
          className={`${
            selectedChat || selectedGroup ? 'flex' : 'hidden md:flex'
          } flex-1 flex-col h-full overflow-hidden`}
        >
          {selectedGroup ? (
            <GroupChatWindow
              selfUser={selfUser}
              group={selectedGroup}
              wallpaper={wallpaper}
              onBack={() => setSelectedGroupId(null)}
            />
          ) : selectedChat ? (
            <ChatWindow
              selfUser={selfUser}
              chat={selectedChat}
              messages={visibleMessages}
              isPeerTyping={Boolean(typingPeers[selectedChat.peer.uid])}
              wallpaper={wallpaper}
              isLockedChat={
                vaultConfig.enabled &&
                vaultConfig.lockedPeerUids.includes(selectedChat.peer.uid)
              }
              onToggleLockChat={() => handleToggleLockChat(selectedChat.peer.uid)}
              onTriggerRain={(kind) => setRainEffect(kind)}
              onScheduleMessage={(content, sendAt) =>
                handleScheduleMessageForPeer(selectedChat.peer, content, sendAt)
              }
              scheduledCount={
                scheduledMsgs.filter(
                  (s) => s.peerAuthUid === selectedChat.peer.authUid
                ).length
              }
              launchTool={pendingChatTool}
              onToolLaunched={() => setPendingChatTool(null)}
              onBack={() => setSelectedPeerUid(null)}
              onSendMessage={handleSendMessage}
              onTyping={(isTyping) => {
                if (vaultConfig.ghostMode) return;
                void setTypingIndicator(
                  selfUser,
                  selectedChat.peer.authUid,
                  isTyping
                );
              }}
              onStartCall={(peer, callType) =>
                void handleStartCall(peer, callType)
              }
              onRefreshChats={() => {}}
              onRefreshMessages={() => {}}
            />
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center p-6 lg:p-8 text-center bg-[#FAFAFA] dark:bg-[#070709] cz-subtle-grid border-b-[4px] border-[#D4AF37] relative overflow-y-auto overflow-x-hidden">
              <div className="absolute -top-28 -right-28 w-96 h-96 rounded-full bg-[#D4AF37]/10 blur-3xl pointer-events-none" />
              <div className="absolute -bottom-28 -left-28 w-96 h-96 rounded-full bg-[#B8860B]/10 blur-3xl pointer-events-none" />

              <motion.div
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.32 }}
                className="max-w-md w-full space-y-6 relative z-10 bg-white/95 dark:bg-[#101014]/95 backdrop-blur-md p-6 lg:p-8 rounded-3xl border border-neutral-200/90 dark:border-[#2A261C] shadow-xl shadow-black/5 dark:shadow-black/50"
              >
                <div className="mx-auto flex items-center justify-center">
                  <CZLogo size={84} className="rounded-3xl shadow-lg shadow-[#D4AF37]/20" />
                </div>
                <div>
                  <h1 className="text-3xl font-bold tracking-tight text-[#0B0B0E] dark:text-[#FAFAFA]">
                    CZ Chat
                  </h1>
                  <p className="mt-2 text-sm text-[#57534E] dark:text-[#A1A1AA] leading-relaxed">
                    Private messaging, voice notes, photos, status updates, and HD voice/video calls using unique CZ UIDs — with zero phone numbers exposed.
                  </p>
                </div>

                <div className="p-4 rounded-2xl bg-[#0A0A0C] border border-[#D4AF37]/30 text-white shadow-lg shadow-black/20 flex flex-wrap items-center justify-between gap-3">
                  <div className="text-left min-w-0">
                    <p className="text-[11px] uppercase tracking-wider text-[#F3D578] font-semibold">
                      Your Unique CZ UID
                    </p>
                    <p className="text-lg font-bold font-mono-uid text-white truncate">
                      {selfUser.uid}
                    </p>
                  </div>
                  <motion.button
                    type="button"
                    whileTap={{ scale: 0.94 }}
                    onClick={() => void handleCopySelfUid()}
                    className="min-h-[44px] px-4 rounded-xl bg-[#D4AF37] hover:bg-[#C19A24] text-[#09090B] text-xs font-bold flex items-center gap-1.5 cursor-pointer shadow-sm shrink-0"
                  >
                    {uidCopied ? (
                      <Check className="w-4 h-4" />
                    ) : (
                      <Copy className="w-4 h-4" />
                    )}
                    {uidCopied ? 'Copied' : 'Copy UID'}
                  </motion.button>
                </div>

                <div className="flex flex-wrap items-center justify-center gap-3">
                  <motion.button
                    type="button"
                    whileHover={{ scale: 1.02 }}
                    whileTap={{ scale: 0.97 }}
                    onClick={() => setShowAddFriend(true)}
                    className="min-h-[46px] px-5 lg:px-6 rounded-xl bg-[#D4AF37] hover:bg-[#C19A24] text-[#09090B] text-sm font-bold inline-flex items-center gap-2 cursor-pointer shadow-sm whitespace-nowrap"
                  >
                    <UserPlus className="w-4 h-4" />
                    Add Friend by UID
                  </motion.button>
                  <button
                    type="button"
                    onClick={() => setShowFeaturesHub(true)}
                    className="min-h-[46px] px-4 rounded-xl border border-[#D4AF37]/40 bg-[#FAF2D6] dark:bg-[#221C0D] hover:bg-[#F3E4B3] dark:hover:bg-[#2D2410] text-[#9A6F07] dark:text-[#F3D578] text-sm font-bold inline-flex items-center gap-2 cursor-pointer whitespace-nowrap"
                  >
                    <LayoutGrid className="w-4 h-4" />
                    All Features
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowSettings(true)}
                    className="min-h-[46px] px-4 rounded-xl border border-neutral-200 dark:border-neutral-700 hover:bg-neutral-50 dark:hover:bg-white/5 text-[#0B0B0E] dark:text-[#FAFAFA] text-sm font-semibold inline-flex items-center gap-2 cursor-pointer whitespace-nowrap"
                  >
                    <Settings className="w-4 h-4" />
                    Settings
                  </button>
                </div>
              </motion.div>
            </div>
          )}
        </main>
      </div>

      {/* Modals & Overlays */}
      <AnimatePresence>
        {showAddFriend && (
          <AddFriendModal
            selfUser={selfUser}
            incomingRequests={incomingRequests}
            onClose={() => setShowAddFriend(false)}
            onChanged={() => {}}
            onOpenChat={handleOpenChat}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {showSettings && (
          <SettingsDrawer
            selfUser={selfUser}
            blockedUsers={blockedUsers}
            darkMode={darkMode}
            wallpaper={wallpaper}
            vaultConfig={vaultConfig}
            onUpdateVault={handleUpdateVault}
            onToggleDarkMode={() => setDarkMode((d) => !d)}
            onChangeWallpaper={handleChangeWallpaper}
            onProfileUpdated={(u) => setSelfUser(u)}
            onRefreshFriends={() => {}}
            onLogout={() => void handleLogout()}
            onOpenPlayStoreKit={
              typeof window !== 'undefined' &&
              !isNativeAndroidAuthAvailable() &&
              !(
                window as unknown as {
                  Capacitor?: { isNativePlatform?: () => boolean };
                }
              ).Capacitor?.isNativePlatform?.() &&
              (window.location.hostname.startsWith('ais-dev-') ||
                window.location.hostname === 'localhost' ||
                window.location.hostname === '127.0.0.1')
                ? () => {
                    setShowSettings(false);
                    setShowPlayStoreKit(true);
                  }
                : undefined
            }
            onOpenLegal={(docType) => {
              setShowSettings(false);
              setLegalModal(docType);
            }}
            onClose={() => setShowSettings(false)}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {showFeaturesHub && (
          <FeaturesHubModal
            vaultConfig={vaultConfig}
            darkMode={darkMode}
            hasChatsOrFriends={chats.length > 0 || friends.length > 0}
            activeChatName={selectedChat?.peer.displayName || chats[0]?.peer.displayName}
            onUpdateVault={handleUpdateVault}
            onToggleDarkMode={() => setDarkMode((d) => !d)}
            onOpenPinSetup={() => {
              setShowFeaturesHub(false);
              setShowHubPinSetup(true);
            }}
            onOpenAddFriend={() => {
              setShowFeaturesHub(false);
              setShowAddFriend(true);
            }}
            onOpenCreateGroup={() => {
              setShowFeaturesHub(false);
              setShowCreateGroup(true);
            }}
            onOpenSettings={() => {
              setShowFeaturesHub(false);
              setShowSettings(true);
            }}
            onOpenUpdatesTab={() => {
              setShowFeaturesHub(false);
              setSelectedPeerUid(null);
              setSelectedGroupId(null);
              setActiveTab('updates');
            }}
            onOpenCallsTab={() => {
              setShowFeaturesHub(false);
              setSelectedPeerUid(null);
              setSelectedGroupId(null);
              setActiveTab('calls');
            }}
            onTestRain={(kind) => {
              setRainEffect(kind);
            }}
            onLaunchChatTool={handleLaunchChatToolFromHub}
            onClose={() => setShowFeaturesHub(false)}
          />
        )}
      </AnimatePresence>

      {showHubPinSetup && (
        <PinSetupModal
          vault={vaultConfig}
          onSave={(next) => {
            handleUpdateVault(next);
            setShowHubPinSetup(false);
            showToast(next.enabled ? 'Vault PIN saved!' : 'Vault PIN disabled');
          }}
          onClose={() => setShowHubPinSetup(false)}
        />
      )}

      {showCreateGroup && (
        <GroupChatModal
          selfUser={selfUser}
          friends={friends}
          onClose={() => setShowCreateGroup(false)}
          onCreated={(grp) => {
            setSelectedPeerUid(null);
            setSelectedGroupId(grp.id);
            showToast(`Group "${grp.name}" created!`);
          }}
        />
      )}

      {pendingLockPeerUid && (
        <PinSetupModal
          vault={vaultConfig}
          onSave={(next) => {
            const updated: VaultConfig = {
              ...next,
              lockedPeerUids: next.lockedPeerUids.includes(pendingLockPeerUid)
                ? next.lockedPeerUids
                : [...next.lockedPeerUids, pendingLockPeerUid],
            };
            handleUpdateVault(updated);
            setPendingLockPeerUid(null);
            showToast('Vault PIN saved & chat locked!');
          }}
          onClose={() => setPendingLockPeerUid(null)}
        />
      )}

      {vaultLocked && vaultConfig.enabled && (
        <VaultLockScreen
          pinHash={vaultConfig.pinHash}
          decoyHash={vaultConfig.decoyHash}
          onUnlock={(isDecoy) => {
            setDecoyMode(isDecoy);
            setVaultLocked(false);
            if (isDecoy) setSelectedPeerUid(null);
          }}
        />
      )}

      {unlockTargetPeerUid && !vaultLocked && (
        <VaultLockScreen
          title="Locked Chat"
          subtitle="Enter your Vault PIN to open this private chat"
          pinHash={vaultConfig.pinHash}
          allowCancel
          onCancel={() => setUnlockTargetPeerUid(null)}
          onUnlock={() => {
            const target = unlockTargetPeerUid;
            setUnlockTargetPeerUid(null);
            setSelectedGroupId(null);
            setSelectedPeerUid(target);
          }}
        />
      )}

      <EmojiRainOverlay effect={rainEffect} onDone={() => setRainEffect(null)} />

      <AnimatePresence>
        {showPlayStoreKit && (
          <PlayStoreCenterModal
            onClose={() => setShowPlayStoreKit(false)}
            onOpenLegal={(docType) => {
              setShowPlayStoreKit(false);
              setLegalModal(docType);
            }}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {legalModal && (
          <LegalView
            docType={legalModal}
            isSignedIn={Boolean(selfUser)}
            userEmail={selfUser.email}
            userUid={selfUser.uid}
            onDeleteAccount={handleDeleteAccount}
            onClose={() => setLegalModal(null)}
            onSwitchDoc={(docType) => setLegalModal(docType)}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {activeCall && (
          <CallOverlay
            call={activeCall}
            localStream={localStream}
            remoteStream={remoteStream}
            micMuted={micMuted}
            cameraOff={cameraOff}
            onAccept={() => void handleAcceptCall()}
            onReject={handleRejectCall}
            onEnd={handleEndCall}
            onToggleMic={handleToggleMic}
            onToggleCamera={handleToggleCamera}
            onSwitchCamera={() => void handleSwitchCamera()}
          />
        )}
      </AnimatePresence>

      {/* Non-intrusive Animated Toast Notification */}
      <AnimatePresence>
        {toastMsg && (
          <motion.div
            initial={{ opacity: 0, y: -14, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -12, scale: 0.96 }}
            transition={{ duration: 0.2 }}
            className="fixed top-4 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-xl bg-[#0A0A0C] text-white text-xs font-medium shadow-xl border border-[#D4AF37]/30 max-w-[90vw] truncate"
          >
            {toastMsg}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
    </MotionConfig>
  );
}
