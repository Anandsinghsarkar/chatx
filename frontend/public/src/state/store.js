/**
 * Lightweight reactive global store for ChatX UI.
 */

class ChatXStore {
  constructor() {
    this.state = {
      publicConfig: null,
      authTokens: null,
      session: null,
      me: null,
      settings: null,
      blockedUsers: [],
      tab: 'chats', // 'chats' | 'status' | 'groups' | 'calls' | 'you'
      chatFilter: 'all', // 'all' | 'unread' | 'favorites' | 'groups' | 'archived'
      chatSearch: '',
      conversations: [],
      activeConversationId: null,
      messagesByConv: new Map(),
      pinnedByConv: new Map(),
      typingByConv: new Map(),
      selectedConversationIds: new Set(),
      statusFeed: { myStatuses: [], recentUpdates: [], viewedUpdates: [], mutedUpdates: [] },
      groups: [],
      groupInvitations: [],
      callHistory: [],
      callFilter: 'all',
      activeCall: null,
      incomingCall: null,
      callMinimized: false,
      settingsOpen: false,
      adminOpen: false,
      isOnlineNetwork: typeof navigator !== 'undefined' ? navigator.onLine : true,
      wsConnected: false,
    };
    this.listeners = new Set();
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(event = 'state') {
    for (const fn of this.listeners) {
      try {
        fn(this.state, event);
      } catch (err) {
        console.error('Store listener error:', err);
      }
    }
  }

  patch(partial, event = 'state') {
    Object.assign(this.state, partial);
    this.emit(event);
  }
}

export const store = new ChatXStore();
