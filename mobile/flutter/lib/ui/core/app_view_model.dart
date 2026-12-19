import 'dart:async';

import 'package:flutter/foundation.dart';

import '../../domain/models/chatx_models.dart';
import '../../data/repositories/chatx_repository.dart';
import '../../data/services/api_client.dart';
import '../../data/services/realtime_service.dart';

/// Auth lifecycle states driven by Firebase Auth + ChatX `/api/auth/session`.
enum AppStage {
  initializing,
  unauthenticated,
  needsVerification,
  needsOnboarding,
  authenticated,
}

/// Active direct/group call banner state.
class ActiveCallState {
  const ActiveCallState({
    required this.callId,
    required this.peerName,
    required this.callType,
    required this.direction,
    required this.status,
    this.startedAt,
  });

  final String callId;
  final String peerName;
  final String callType;
  final String direction;
  final String status;
  final DateTime? startedAt;

  ActiveCallState copyWith({String? status, DateTime? startedAt}) {
    return ActiveCallState(
      callId: callId,
      peerName: peerName,
      callType: callType,
      direction: direction,
      status: status ?? this.status,
      startedAt: startedAt ?? this.startedAt,
    );
  }
}

/// Top-level MVVM ViewModel managing authentication, live chats, status feed,
/// groups, calls, and settings across the app.
class AppViewModel extends ChangeNotifier {
  AppViewModel({
    required ChatxRepository repository,
    required RealtimeService realtimeService,
  })  : _repo = repository,
        _realtime = realtimeService;

  final ChatxRepository _repo;
  final RealtimeService _realtime;

  ChatxRepository get repository => _repo;

  StreamSubscription<Map<String, dynamic>>? _rtSub;

  AppStage _stage = AppStage.initializing;
  AppStage get stage => _stage;

  PublicConfig? _publicConfig;
  PublicConfig? get publicConfig => _publicConfig;

  ChatUser? _me;
  ChatUser? get me => _me;

  String? _bootError;
  String? get bootError => _bootError;

  int _tabIndex = 0;
  int get tabIndex => _tabIndex;

  String _chatFilter = 'all';
  String get chatFilter => _chatFilter;

  String _chatSearch = '';
  String get chatSearch => _chatSearch;

  List<Conversation> _conversations = const <Conversation>[];
  List<Conversation> get conversations => _conversations;

  String? _activeConversationId;
  String? get activeConversationId => _activeConversationId;

  final Map<String, List<ChatMessage>> _messagesByConv =
      <String, List<ChatMessage>>{};
  final Map<String, List<ChatMessage>> _pinnedByConv =
      <String, List<ChatMessage>>{};

  StatusFeed _statusFeed = const StatusFeed();
  StatusFeed get statusFeed => _statusFeed;

  List<GroupInfo> _groups = const <GroupInfo>[];
  List<GroupInfo> get groups => _groups;

  List<GroupInvitation> _groupInvitations = const <GroupInvitation>[];
  List<GroupInvitation> get groupInvitations => _groupInvitations;

  String _callFilter = 'all';
  String get callFilter => _callFilter;

  List<CallHistoryEntry> _callHistory = const <CallHistoryEntry>[];
  List<CallHistoryEntry> get callHistory => _callHistory;

  AppSettingsBundle? _settings;
  AppSettingsBundle? get settings => _settings;

  ActiveCallState? _activeCall;
  ActiveCallState? get activeCall => _activeCall;

  bool get wsConnected => _realtime.isConnected;

  List<ChatMessage> messagesFor(String convId) =>
      _messagesByConv[convId] ?? const <ChatMessage>[];

  List<ChatMessage> pinnedFor(String convId) =>
      _pinnedByConv[convId] ?? const <ChatMessage>[];

  Conversation? get activeConversation {
    final id = _activeConversationId;
    if (id == null) return null;
    for (final c in _conversations) {
      if (c.id == id) return c;
    }
    return null;
  }

  Future<void> bootstrap() async {
    _stage = AppStage.initializing;
    _bootError = null;
    notifyListeners();
    try {
      _publicConfig = await _repo.fetchPublicConfig();
      await _repo.loadStoredSession();
      await syncAuthAndHydrate();
    } catch (err) {
      _bootError = err.toString();
      _stage = AppStage.unauthenticated;
      notifyListeners();
    }
  }

  Future<void> syncAuthAndHydrate() async {
    final stored = _repo.currentAuthSession;
    if (stored == null || stored.idToken.isEmpty) {
      await _realtime.disconnect();
      _me = null;
      _stage = AppStage.unauthenticated;
      notifyListeners();
      return;
    }

    try {
      final sess = await _repo.fetchSessionState();
      if (!sess.emailVerified) {
        _me = sess.user;
        _stage = AppStage.needsVerification;
        notifyListeners();
        return;
      }
      if (sess.needsOnboarding || sess.user == null) {
        _me = null;
        _stage = AppStage.needsOnboarding;
        notifyListeners();
        return;
      }

      _me = sess.user;
      _stage = AppStage.authenticated;
      notifyListeners();

      await Future.wait(<Future<void>>[
        refreshSettings(),
        refreshConversations(),
        refreshStatusFeed(),
        refreshGroups(),
        refreshCallHistory(),
        _repo.registerAndroidDevice(),
      ]);

      await _rtSub?.cancel();
      _rtSub = _realtime.events.listen(_handleRealtimeEvent);
      await _realtime.connect(
        transport: _publicConfig?.realtimeTransport ?? 'websocket',
      );
      notifyListeners();
    } on ApiException catch (err) {
      if (err.statusCode == 401) {
        await _repo.logout();
        _me = null;
        _stage = AppStage.unauthenticated;
      } else {
        _bootError = err.message;
        _stage = AppStage.unauthenticated;
      }
      notifyListeners();
    }
  }

  void handleSessionExpired() {
    _realtime.disconnect();
    _me = null;
    _activeConversationId = null;
    _stage = AppStage.unauthenticated;
    notifyListeners();
  }

  void setTabIndex(int index) {
    if (_tabIndex == index) return;
    _tabIndex = index;
    notifyListeners();
  }

  Future<void> signIn(String email, String password) async {
    await _repo.signIn(email, password);
    await syncAuthAndHydrate();
  }

  Future<AuthSession> signUp({
    required String displayName,
    required String username,
    required String email,
    required String password,
    String phoneNumber = '',
  }) async {
    final res = await _repo.signUpAndRegister(
      displayName: displayName,
      username: username,
      email: email,
      password: password,
      phoneNumber: phoneNumber,
    );
    await syncAuthAndHydrate();
    return res;
  }

  Future<void> verifyAndContinue({String? devCode}) async {
    if (devCode != null && devCode.trim().isNotEmpty) {
      await _repo.confirmDevEmailVerification(devCode);
    } else {
      await _repo.reloadVerificationStatus();
    }
    await syncAuthAndHydrate();
  }

  Future<void> completeOnboarding({
    required String displayName,
    required String username,
    String phoneNumber = '',
  }) async {
    await _repo.completeOnboarding(
      displayName: displayName,
      username: username,
      phoneNumber: phoneNumber,
    );
    await syncAuthAndHydrate();
  }

  Future<void> logout() async {
    await _realtime.disconnect();
    await _repo.logout();
    _me = null;
    _conversations = const <Conversation>[];
    _messagesByConv.clear();
    _pinnedByConv.clear();
    _groups = const <GroupInfo>[];
    _groupInvitations = const <GroupInvitation>[];
    _callHistory = const <CallHistoryEntry>[];
    _activeConversationId = null;
    _activeCall = null;
    _stage = AppStage.unauthenticated;
    notifyListeners();
  }

  Future<void> deleteMyAccount() async {
    await _realtime.disconnect();
    await _repo.deleteAccount();
    _me = null;
    _activeConversationId = null;
    _stage = AppStage.unauthenticated;
    notifyListeners();
  }

  // ---------------------------------------------------------------------------
  // Refreshers
  // ---------------------------------------------------------------------------

  Future<void> refreshConversations() async {
    try {
      _conversations = await _repo.listConversations(
        filter: _chatFilter,
        query: _chatSearch,
      );
      notifyListeners();
    } catch (_) {
      // keep existing conversations on transient error
    }
  }

  Future<void> setChatFilter(String filter) async {
    _chatFilter = filter;
    notifyListeners();
    await refreshConversations();
  }

  Future<void> setChatSearch(String query) async {
    _chatSearch = query;
    await refreshConversations();
  }

  Future<void> loadMessages(String convId, {String query = ''}) async {
    final res = await _repo.listMessages(convId, query: query);
    _messagesByConv[convId] = res.messages;
    _pinnedByConv[convId] = res.pinned;
    notifyListeners();
    await _repo.markConversationRead(convId);
  }

  void setActiveConversation(String? convId) {
    _activeConversationId = convId;
    notifyListeners();
    if (convId != null) {
      loadMessages(convId).catchError((_) {});
    }
  }

  Future<Conversation> openDirectChatWith(String targetUserId) async {
    final conv = await _repo.startOrOpenDirectChat(targetUserId);
    final idx = _conversations.indexWhere((c) => c.id == conv.id);
    if (idx >= 0) {
      final copy = List<Conversation>.from(_conversations);
      copy[idx] = conv;
      _conversations = copy;
    } else {
      _conversations = <Conversation>[conv, ..._conversations];
    }
    _activeConversationId = conv.id;
    notifyListeners();
    await loadMessages(conv.id);
    refreshConversations();
    return conv;
  }

  Future<void> sendTextMessage(
    String convId,
    String body, {
    String? replyToMessageId,
  }) async {
    final msg = await _repo.sendTextMessage(
      convId,
      body,
      replyToMessageId: replyToMessageId,
    );
    _appendUniqueMessage(convId, msg);
    notifyListeners();
    refreshConversations();
  }

  Future<void> sendImageMessage(
    String convId, {
    required Uint8List bytes,
    required String filename,
    String caption = '',
    String? replyToMessageId,
  }) async {
    final msg = await _repo.sendImageMessage(
      convId,
      bytes: bytes,
      filename: filename,
      caption: caption,
      replyToMessageId: replyToMessageId,
    );
    _appendUniqueMessage(convId, msg);
    notifyListeners();
    refreshConversations();
  }

  void _appendUniqueMessage(String convId, ChatMessage msg) {
    final current = List<ChatMessage>.from(_messagesByConv[convId] ?? const <ChatMessage>[]);
    if (!current.any((m) => m.id == msg.id)) {
      current.add(msg);
      _messagesByConv[convId] = current;
    }
  }

  Future<void> refreshStatusFeed() async {
    try {
      _statusFeed = await _repo.getStatusFeed();
      notifyListeners();
    } catch (_) {}
  }

  Future<void> refreshGroups({String query = ''}) async {
    try {
      final results = await Future.wait(<Future<dynamic>>[
        _repo.listGroups(query: query),
        _repo.listGroupInvitations(),
      ]);
      _groups = results[0] as List<GroupInfo>;
      _groupInvitations = results[1] as List<GroupInvitation>;
      notifyListeners();
    } catch (_) {}
  }

  Future<void> refreshCallHistory() async {
    try {
      _callHistory = await _repo.listCallHistory(filter: _callFilter);
      notifyListeners();
    } catch (_) {}
  }

  Future<void> setCallFilter(String filter) async {
    _callFilter = filter;
    notifyListeners();
    await refreshCallHistory();
  }

  Future<void> refreshSettings() async {
    try {
      _settings = await _repo.getSettings();
      notifyListeners();
    } catch (_) {}
  }

  Future<void> updateAppSettings(Map<String, dynamic> patch) async {
    final updated = await _repo.updateAppSettings(patch);
    if (_settings != null) {
      _settings = _settings!.copyWith(app: updated);
      notifyListeners();
    }
  }

  Future<void> updatePrivacy(Map<String, dynamic> patch) async {
    final updated = await _repo.updatePrivacy(patch);
    if (_settings != null) {
      _settings = _settings!.copyWith(privacy: updated);
      notifyListeners();
    }
  }

  Future<void> updateNotifications(Map<String, dynamic> patch) async {
    final updated = await _repo.updateNotifications(patch);
    if (_settings != null) {
      _settings = _settings!.copyWith(notifications: updated);
      notifyListeners();
    }
  }

  Future<void> refreshMe() async {
    _me = await _repo.getMyProfile();
    notifyListeners();
  }

  // ---------------------------------------------------------------------------
  // Calls
  // ---------------------------------------------------------------------------

  Future<void> startDirectCall(
    ChatUser peer,
    String callType, {
    String? conversationId,
  }) async {
    final call = await _repo.initiateDirectCall(
      targetUserId: peer.id,
      callType: callType,
      conversationId: conversationId,
    );
    _activeCall = ActiveCallState(
      callId: (call['id'] ?? '').toString(),
      peerName: peer.displayName,
      callType: callType,
      direction: 'outgoing',
      status: 'ringing',
      startedAt: DateTime.now(),
    );
    notifyListeners();
    refreshCallHistory();
  }

  Future<void> acceptIncomingCall() async {
    final call = _activeCall;
    if (call == null) return;
    await _repo.respondDirectCall(call.callId, true);
    _activeCall = call.copyWith(status: 'connected', startedAt: DateTime.now());
    notifyListeners();
  }

  Future<void> declineOrEndActiveCall() async {
    final call = _activeCall;
    if (call == null) return;
    if (call.direction == 'incoming' && call.status == 'ringing') {
      await _repo.respondDirectCall(call.callId, false).catchError((_) {});
    } else {
      await _repo.updateDirectCallState(call.callId, 'ended').catchError((_) {});
    }
    _activeCall = null;
    notifyListeners();
    refreshCallHistory();
  }

  // ---------------------------------------------------------------------------
  // Realtime Event Handler
  // ---------------------------------------------------------------------------

  void _handleRealtimeEvent(Map<String, dynamic> evt) {
    final type = evt['type']?.toString() ?? '';
    switch (type) {
      case 'sync.tick':
        refreshConversations();
        final activeId = _activeConversationId;
        if (activeId != null) loadMessages(activeId).catchError((_) {});
      case 'message.created':
        final convId = evt['conversationId']?.toString() ?? '';
        final rawMsg = evt['message'];
        if (convId.isNotEmpty && rawMsg is Map) {
          _appendUniqueMessage(
            convId,
            ChatMessage.fromJson(Map<String, dynamic>.from(rawMsg)),
          );
          if (_activeConversationId == convId) {
            _repo.markConversationRead(convId);
          }
          notifyListeners();
        }
        refreshConversations();
      case 'message.edited':
      case 'message.deleted':
      case 'message.reactions':
      case 'receipt.updated':
        final convId = evt['conversationId']?.toString() ?? '';
        if (convId.isNotEmpty && _activeConversationId == convId) {
          loadMessages(convId).catchError((_) {});
        }
        refreshConversations();
      case 'typing.updated':
        final convId = evt['conversationId']?.toString() ?? '';
        final uid = evt['userId']?.toString() ?? '';
        final dname = evt['displayName']?.toString() ?? 'User';
        final isTyping = evt['isTyping'] == true;
        final idx = _conversations.indexWhere((c) => c.id == convId);
        if (idx >= 0) {
          final conv = _conversations[idx];
          final others = conv.typingUsers.where((u) => u.userId != uid).toList();
          if (isTyping) {
            others.add(TypingUser(userId: uid, displayName: dname));
          }
          final copy = List<Conversation>.from(_conversations);
          copy[idx] = conv.copyWith(typingUsers: others);
          _conversations = copy;
          notifyListeners();
        }
      case 'presence.updated':
        final uid = evt['userId']?.toString() ?? '';
        final online = evt['isOnline'] == true;
        final lastSeen = (evt['lastSeenAt'] as num?)?.toInt();
        var changed = false;
        final copy = _conversations.map((c) {
          if (!c.isGroup && c.peer?.id == uid) {
            changed = true;
            return c.copyWith(
              peer: c.peer!.copyWith(isOnline: online, lastSeenAt: lastSeen),
            );
          }
          return c;
        }).toList();
        if (changed) {
          _conversations = copy;
          notifyListeners();
        }
      case 'call.incoming':
        final caller = evt['caller'];
        final callerName = caller is Map
            ? (caller['displayName'] ?? 'ChatX User').toString()
            : 'ChatX User';
        _activeCall = ActiveCallState(
          callId: (evt['callId'] ?? '').toString(),
          peerName: callerName,
          callType: (evt['callType'] ?? 'audio').toString(),
          direction: 'incoming',
          status: 'ringing',
        );
        notifyListeners();
      case 'call.accepted':
        if (_activeCall != null && _activeCall!.callId == evt['callId']?.toString()) {
          _activeCall = _activeCall!.copyWith(
            status: 'connected',
            startedAt: DateTime.now(),
          );
          notifyListeners();
        }
      case 'call.ended':
      case 'call.declined':
        if (_activeCall != null && _activeCall!.callId == evt['callId']?.toString()) {
          _activeCall = null;
          notifyListeners();
          refreshCallHistory();
        }
      case 'group.invitation':
      case 'group.added':
        refreshGroups();
        refreshConversations();
    }
  }

  @override
  void dispose() {
    _rtSub?.cancel();
    _realtime.dispose();
    super.dispose();
  }
}
