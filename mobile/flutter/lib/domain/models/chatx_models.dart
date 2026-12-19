import '../../core/config/app_constants.dart';

int _asInt(Object? v, [int fallback = 0]) {
  if (v is int) return v;
  if (v is num) return v.toInt();
  if (v is String) return int.tryParse(v) ?? fallback;
  return fallback;
}

bool _asBool(Object? v, [bool fallback = false]) {
  if (v is bool) return v;
  if (v is int) return v != 0;
  if (v is String) return v == 'true' || v == '1';
  return fallback;
}

String _asString(Object? v, [String fallback = '']) =>
    v == null ? fallback : v.toString();

String? _asNullableUrl(Object? v) {
  final raw = v?.toString().trim() ?? '';
  if (raw.isEmpty) return null;
  return AppConstants.resolveUrl(raw);
}

Map<String, dynamic> _asMap(Object? v) =>
    v is Map<String, dynamic> ? v : (v is Map ? Map<String, dynamic>.from(v) : <String, dynamic>{});

List<Map<String, dynamic>> _asMapList(Object? v) {
  if (v is! List) return const <Map<String, dynamic>>[];
  return v.map(_asMap).toList(growable: false);
}

/// Public server configuration from `/api/public-config`.
class PublicConfig {
  const PublicConfig({
    required this.appName,
    required this.authMode,
    required this.realtimeTransport,
    required this.firebaseConfigured,
    this.firebaseProjectId,
    this.firebaseApiKey,
    required this.firestoreConfigured,
    required this.mediaBackend,
    required this.chatDataBackend,
    required this.chatDataBackupEnabled,
    required this.maxImageBytes,
  });

  final String appName;
  final String authMode;
  final String realtimeTransport;
  final bool firebaseConfigured;
  final String? firebaseProjectId;
  final String? firebaseApiKey;
  final bool firestoreConfigured;
  final String mediaBackend;
  final String chatDataBackend;
  final bool chatDataBackupEnabled;
  final int maxImageBytes;

  bool get isDevEmulator => authMode == 'dev-emulator';

  factory PublicConfig.fromJson(Map<String, dynamic> json) {
    final fb = _asMap(json['firebase']);
    final fs = _asMap(fb['firestore']);
    final st = _asMap(json['storage']);
    return PublicConfig(
      appName: _asString(json['appName'], 'ChatX'),
      authMode: _asString(json['authMode'], 'firebase'),
      realtimeTransport: _asString(json['realtimeTransport'], 'websocket'),
      firebaseConfigured: _asBool(fb['configured']),
      firebaseProjectId: fb['projectId']?.toString(),
      firebaseApiKey: fb['apiKey']?.toString(),
      firestoreConfigured: _asBool(fs['configured']),
      mediaBackend: _asString(st['mediaBackend'], 'huggingface'),
      chatDataBackend: _asString(st['chatDataBackend'], 'sqlite'),
      chatDataBackupEnabled: _asBool(st['chatDataBackupEnabled']),
      maxImageBytes: _asInt(st['maxImageBytes'], AppConstants.maxImageBytes),
    );
  }
}

/// Stored Firebase/dev auth tokens.
class AuthSession {
  const AuthSession({
    required this.idToken,
    this.refreshToken,
    this.localId,
    this.email,
    required this.emailVerified,
    required this.expiresAtMs,
    this.devVerificationCode,
  });

  final String idToken;
  final String? refreshToken;
  final String? localId;
  final String? email;
  final bool emailVerified;
  final int expiresAtMs;
  final String? devVerificationCode;

  AuthSession copyWith({
    String? idToken,
    String? refreshToken,
    String? localId,
    String? email,
    bool? emailVerified,
    int? expiresAtMs,
    String? devVerificationCode,
  }) {
    return AuthSession(
      idToken: idToken ?? this.idToken,
      refreshToken: refreshToken ?? this.refreshToken,
      localId: localId ?? this.localId,
      email: email ?? this.email,
      emailVerified: emailVerified ?? this.emailVerified,
      expiresAtMs: expiresAtMs ?? this.expiresAtMs,
      devVerificationCode: devVerificationCode ?? this.devVerificationCode,
    );
  }

  Map<String, dynamic> toJson() => <String, dynamic>{
        'idToken': idToken,
        'refreshToken': refreshToken,
        'localId': localId,
        'email': email,
        'emailVerified': emailVerified,
        'expiresAt': expiresAtMs,
        'devVerificationCode': devVerificationCode,
      };

  factory AuthSession.fromJson(Map<String, dynamic> json) {
    return AuthSession(
      idToken: _asString(json['idToken']),
      refreshToken: json['refreshToken']?.toString(),
      localId: json['localId']?.toString(),
      email: json['email']?.toString(),
      emailVerified: _asBool(json['emailVerified']),
      expiresAtMs: _asInt(json['expiresAt']),
      devVerificationCode: json['devVerificationCode']?.toString(),
    );
  }
}

/// Public or authenticated ChatX user profile.
class ChatUser {
  const ChatUser({
    required this.id,
    required this.username,
    required this.chatmail,
    required this.displayName,
    this.bio = '',
    this.avatarUrl,
    this.privateEmail,
    this.phoneNumber,
    this.emailVerified = false,
    this.role = 'user',
    this.isOnline = false,
    this.presenceHidden = false,
    this.blockedByMe = false,
    this.lastSeenAt,
    this.qrToken,
    this.qrUrl,
    this.accountStatus = 'active',
  });

  final String id;
  final String username;
  final String chatmail;
  final String displayName;
  final String bio;
  final String? avatarUrl;
  final String? privateEmail;
  final String? phoneNumber;
  final bool emailVerified;
  final String role;
  final bool isOnline;
  final bool presenceHidden;
  final bool blockedByMe;
  final int? lastSeenAt;
  final String? qrToken;
  final String? qrUrl;
  final String accountStatus;

  bool get isAdmin => role == 'admin';

  String get initials {
    final parts = displayName.trim().split(RegExp(r'\s+')).where((p) => p.isNotEmpty).toList();
    if (parts.isEmpty) return username.isNotEmpty ? username[0].toUpperCase() : 'C';
    if (parts.length == 1) return parts[0].substring(0, parts[0].length >= 2 ? 2 : 1).toUpperCase();
    return '${parts[0][0]}${parts[1][0]}'.toUpperCase();
  }

  ChatUser copyWith({
    bool? isOnline,
    int? lastSeenAt,
    bool? blockedByMe,
    String? displayName,
    String? username,
    String? chatmail,
    String? bio,
    String? avatarUrl,
  }) {
    return ChatUser(
      id: id,
      username: username ?? this.username,
      chatmail: chatmail ?? this.chatmail,
      displayName: displayName ?? this.displayName,
      bio: bio ?? this.bio,
      avatarUrl: avatarUrl ?? this.avatarUrl,
      privateEmail: privateEmail,
      phoneNumber: phoneNumber,
      emailVerified: emailVerified,
      role: role,
      isOnline: isOnline ?? this.isOnline,
      presenceHidden: presenceHidden,
      blockedByMe: blockedByMe ?? this.blockedByMe,
      lastSeenAt: lastSeenAt ?? this.lastSeenAt,
      qrToken: qrToken,
      qrUrl: qrUrl,
      accountStatus: accountStatus,
    );
  }

  factory ChatUser.fromJson(Map<String, dynamic> json) {
    return ChatUser(
      id: _asString(json['id']),
      username: _asString(json['username']),
      chatmail: _asString(json['chatmail']),
      displayName: _asString(json['displayName'], _asString(json['username'], 'ChatX User')),
      bio: _asString(json['bio']),
      avatarUrl: _asNullableUrl(json['avatarUrl']),
      privateEmail: (json['privateEmail'] ?? json['email'])?.toString(),
      phoneNumber: json['phoneNumber']?.toString(),
      emailVerified: _asBool(json['emailVerified']),
      role: _asString(json['role'], 'user'),
      isOnline: _asBool(json['isOnline']),
      presenceHidden: _asBool(json['presenceHidden']),
      blockedByMe: _asBool(json['blockedByMe']),
      lastSeenAt: json['lastSeenAt'] != null ? _asInt(json['lastSeenAt']) : null,
      qrToken: json['qrToken']?.toString(),
      qrUrl: json['qrUrl']?.toString(),
      accountStatus: _asString(json['accountStatus'], 'active'),
    );
  }
}

/// Group metadata embedded inside a conversation or groups list.
class GroupInfo {
  const GroupInfo({
    required this.id,
    required this.name,
    this.description = '',
    this.avatarUrl,
    this.conversationId,
    this.memberCount = 0,
    this.myRole = 'member',
    this.whoCanSend = 'all',
    this.members = const <GroupMember>[],
  });

  final String id;
  final String name;
  final String description;
  final String? avatarUrl;
  final String? conversationId;
  final int memberCount;
  final String myRole;
  final String whoCanSend;
  final List<GroupMember> members;

  bool get isAdmin => myRole == 'owner' || myRole == 'admin';

  factory GroupInfo.fromJson(Map<String, dynamic> json) {
    final memberList = _asMapList(json['members']).map(GroupMember.fromJson).toList();
    return GroupInfo(
      id: _asString(json['id']),
      name: _asString(json['name'], 'Group'),
      description: _asString(json['description']),
      avatarUrl: _asNullableUrl(json['avatarUrl']),
      conversationId: json['conversationId']?.toString(),
      memberCount: _asInt(json['memberCount'], memberList.length),
      myRole: _asString(json['myRole'], 'member'),
      whoCanSend: _asString(json['whoCanSend'], 'all'),
      members: memberList,
    );
  }
}

/// Member entry inside a group detail response.
class GroupMember {
  const GroupMember({
    required this.userId,
    required this.displayName,
    required this.username,
    required this.chatmail,
    required this.role,
    this.avatarUrl,
    this.isOnline = false,
  });

  final String userId;
  final String displayName;
  final String username;
  final String chatmail;
  final String role;
  final String? avatarUrl;
  final bool isOnline;

  factory GroupMember.fromJson(Map<String, dynamic> json) {
    return GroupMember(
      userId: _asString(json['userId'] ?? json['id']),
      displayName: _asString(json['displayName'], 'Member'),
      username: _asString(json['username']),
      chatmail: _asString(json['chatmail']),
      role: _asString(json['role'], 'member'),
      avatarUrl: _asNullableUrl(json['avatarUrl']),
      isOnline: _asBool(json['isOnline']),
    );
  }
}

/// Pending invitation to join a group.
class GroupInvitation {
  const GroupInvitation({
    required this.id,
    required this.groupId,
    required this.groupName,
    required this.invitedByName,
    required this.invitedByChatmail,
  });

  final String id;
  final String groupId;
  final String groupName;
  final String invitedByName;
  final String invitedByChatmail;

  factory GroupInvitation.fromJson(Map<String, dynamic> json) {
    return GroupInvitation(
      id: _asString(json['id']),
      groupId: _asString(json['groupId']),
      groupName: _asString(json['groupName'], 'ChatX Group'),
      invitedByName: _asString(json['invitedByName'], 'Someone'),
      invitedByChatmail: _asString(json['invitedByChatmail']),
    );
  }
}

/// Live typing user pill in a conversation.
class TypingUser {
  const TypingUser({required this.userId, required this.displayName});

  final String userId;
  final String displayName;

  factory TypingUser.fromJson(Map<String, dynamic> json) {
    return TypingUser(
      userId: _asString(json['userId']),
      displayName: _asString(json['displayName'], 'Someone'),
    );
  }
}

/// Direct or group conversation summary.
class Conversation {
  const Conversation({
    required this.id,
    required this.type,
    this.peer,
    this.group,
    this.lastMessagePreview = '',
    this.lastMessageAt,
    this.unreadCount = 0,
    this.isPinned = false,
    this.isFavorite = false,
    this.isArchived = false,
    this.isMuted = false,
    this.disappearingSeconds = 0,
    this.typingUsers = const <TypingUser>[],
  });

  final String id;
  final String type;
  final ChatUser? peer;
  final GroupInfo? group;
  final String lastMessagePreview;
  final int? lastMessageAt;
  final int unreadCount;
  final bool isPinned;
  final bool isFavorite;
  final bool isArchived;
  final bool isMuted;
  final int disappearingSeconds;
  final List<TypingUser> typingUsers;

  bool get isGroup => type == 'group';
  String get title => isGroup ? (group?.name ?? 'Group') : (peer?.displayName ?? 'ChatX User');
  String get subtitle => isGroup ? '${group?.memberCount ?? 0} members' : (peer?.chatmail ?? '');
  String? get avatarUrl => isGroup ? group?.avatarUrl : peer?.avatarUrl;

  Conversation copyWith({
    ChatUser? peer,
    List<TypingUser>? typingUsers,
    int? unreadCount,
    String? lastMessagePreview,
    int? lastMessageAt,
  }) {
    return Conversation(
      id: id,
      type: type,
      peer: peer ?? this.peer,
      group: group,
      lastMessagePreview: lastMessagePreview ?? this.lastMessagePreview,
      lastMessageAt: lastMessageAt ?? this.lastMessageAt,
      unreadCount: unreadCount ?? this.unreadCount,
      isPinned: isPinned,
      isFavorite: isFavorite,
      isArchived: isArchived,
      isMuted: isMuted,
      disappearingSeconds: disappearingSeconds,
      typingUsers: typingUsers ?? this.typingUsers,
    );
  }

  factory Conversation.fromJson(Map<String, dynamic> json) {
    return Conversation(
      id: _asString(json['id']),
      type: _asString(json['type'], 'direct'),
      peer: json['peer'] != null ? ChatUser.fromJson(_asMap(json['peer'])) : null,
      group: json['group'] != null ? GroupInfo.fromJson(_asMap(json['group'])) : null,
      lastMessagePreview: _asString(json['lastMessagePreview']),
      lastMessageAt: json['lastMessageAt'] != null ? _asInt(json['lastMessageAt']) : null,
      unreadCount: _asInt(json['unreadCount']),
      isPinned: _asBool(json['isPinned']),
      isFavorite: _asBool(json['isFavorite']),
      isArchived: _asBool(json['isArchived']),
      isMuted: _asBool(json['isMuted']),
      disappearingSeconds: _asInt(json['disappearingSeconds']),
      typingUsers: _asMapList(json['typingUsers']).map(TypingUser.fromJson).toList(),
    );
  }
}

/// Image attachment metadata attached to a chat message or status.
class MediaAttachment {
  const MediaAttachment({
    required this.id,
    required this.filename,
    required this.mimeType,
    required this.sizeBytes,
    this.downloadUrl,
    this.expired = false,
  });

  final String id;
  final String filename;
  final String mimeType;
  final int sizeBytes;
  final String? downloadUrl;
  final bool expired;

  factory MediaAttachment.fromJson(Map<String, dynamic> json) {
    return MediaAttachment(
      id: _asString(json['id']),
      filename: _asString(json['filename'], 'image.jpg'),
      mimeType: _asString(json['mimeType'], 'image/jpeg'),
      sizeBytes: _asInt(json['sizeBytes']),
      downloadUrl: _asNullableUrl(json['downloadUrl']),
      expired: _asBool(json['expired']),
    );
  }
}

/// Aggregated emoji reaction pill on a message.
class MessageReaction {
  const MessageReaction({
    required this.emoji,
    required this.count,
    required this.reactedByMe,
  });

  final String emoji;
  final int count;
  final bool reactedByMe;

  factory MessageReaction.fromJson(Map<String, dynamic> json) {
    return MessageReaction(
      emoji: _asString(json['emoji']),
      count: _asInt(json['count']),
      reactedByMe: _asBool(json['reactedByMe']),
    );
  }
}

/// Quoted reply snippet inside a message.
class ReplyPreview {
  const ReplyPreview({
    required this.id,
    required this.senderName,
    required this.body,
  });

  final String id;
  final String senderName;
  final String body;

  factory ReplyPreview.fromJson(Map<String, dynamic> json) {
    return ReplyPreview(
      id: _asString(json['id']),
      senderName: _asString(json['senderName'], 'User'),
      body: _asString(json['body'], 'Photo'),
    );
  }
}

/// Individual chat message.
class ChatMessage {
  const ChatMessage({
    required this.id,
    required this.conversationId,
    required this.senderId,
    required this.senderName,
    required this.type,
    required this.body,
    required this.status,
    required this.createdAt,
    this.editedAt,
    this.deletedForEveryone = false,
    this.forwarded = false,
    this.isStarred = false,
    this.isPinned = false,
    this.replyTo,
    this.media,
    this.reactions = const <MessageReaction>[],
  });

  final String id;
  final String conversationId;
  final String senderId;
  final String senderName;
  final String type;
  final String body;
  final String status;
  final int createdAt;
  final int? editedAt;
  final bool deletedForEveryone;
  final bool forwarded;
  final bool isStarred;
  final bool isPinned;
  final ReplyPreview? replyTo;
  final MediaAttachment? media;
  final List<MessageReaction> reactions;

  factory ChatMessage.fromJson(Map<String, dynamic> json) {
    return ChatMessage(
      id: _asString(json['id']),
      conversationId: _asString(json['conversationId']),
      senderId: _asString(json['senderId']),
      senderName: _asString(json['senderName'], 'User'),
      type: _asString(json['type'], 'text'),
      body: _asString(json['body']),
      status: _asString(json['status'], 'sent'),
      createdAt: _asInt(json['createdAt']),
      editedAt: json['editedAt'] != null ? _asInt(json['editedAt']) : null,
      deletedForEveryone: _asBool(json['deletedForEveryone']),
      forwarded: _asBool(json['forwarded']),
      isStarred: _asBool(json['isStarred']),
      isPinned: _asBool(json['isPinned']),
      replyTo: json['replyTo'] != null ? ReplyPreview.fromJson(_asMap(json['replyTo'])) : null,
      media: json['media'] != null ? MediaAttachment.fromJson(_asMap(json['media'])) : null,
      reactions: _asMapList(json['reactions']).map(MessageReaction.fromJson).toList(),
    );
  }
}

/// 24-hour status item.
class StatusItem {
  const StatusItem({
    required this.id,
    required this.caption,
    required this.privacyMode,
    required this.createdAt,
    required this.expiresAt,
    this.media,
    this.viewedByMe = false,
    this.viewCount = 0,
  });

  final String id;
  final String caption;
  final String privacyMode;
  final int createdAt;
  final int expiresAt;
  final MediaAttachment? media;
  final bool viewedByMe;
  final int viewCount;

  factory StatusItem.fromJson(Map<String, dynamic> json) {
    final viewers = json['viewers'];
    return StatusItem(
      id: _asString(json['id']),
      caption: _asString(json['caption']),
      privacyMode: _asString(json['privacyMode'], 'everyone'),
      createdAt: _asInt(json['createdAt']),
      expiresAt: _asInt(json['expiresAt']),
      media: json['media'] != null ? MediaAttachment.fromJson(_asMap(json['media'])) : null,
      viewedByMe: _asBool(json['viewedByMe']),
      viewCount: _asInt(json['viewCount'], viewers is List ? viewers.length : 0),
    );
  }
}

/// Grouped status bucket per user.
class StatusBucket {
  const StatusBucket({
    required this.user,
    required this.items,
    required this.hasUnviewed,
    required this.isMuted,
    required this.latestAt,
  });

  final ChatUser user;
  final List<StatusItem> items;
  final bool hasUnviewed;
  final bool isMuted;
  final int latestAt;

  factory StatusBucket.fromJson(Map<String, dynamic> json) {
    return StatusBucket(
      user: ChatUser.fromJson(_asMap(json['user'])),
      items: _asMapList(json['items']).map(StatusItem.fromJson).toList(),
      hasUnviewed: _asBool(json['hasUnviewed']),
      isMuted: _asBool(json['isMuted']),
      latestAt: _asInt(json['latestAt']),
    );
  }
}

/// User's full status feed (`/api/statuses`).
class StatusFeed {
  const StatusFeed({
    this.myStatuses = const <StatusItem>[],
    this.recentUpdates = const <StatusBucket>[],
    this.viewedUpdates = const <StatusBucket>[],
    this.mutedUpdates = const <StatusBucket>[],
  });

  final List<StatusItem> myStatuses;
  final List<StatusBucket> recentUpdates;
  final List<StatusBucket> viewedUpdates;
  final List<StatusBucket> mutedUpdates;

  factory StatusFeed.fromJson(Map<String, dynamic> json) {
    return StatusFeed(
      myStatuses: _asMapList(json['myStatuses']).map(StatusItem.fromJson).toList(),
      recentUpdates: _asMapList(json['recentUpdates']).map(StatusBucket.fromJson).toList(),
      viewedUpdates: _asMapList(json['viewedUpdates']).map(StatusBucket.fromJson).toList(),
      mutedUpdates: _asMapList(json['mutedUpdates']).map(StatusBucket.fromJson).toList(),
    );
  }
}

/// Call log item from `/api/calls/history`.
class CallHistoryEntry {
  const CallHistoryEntry({
    required this.id,
    this.peerUserId,
    required this.displayName,
    required this.chatmail,
    required this.direction,
    required this.callType,
    required this.status,
    required this.startedAt,
    this.durationSeconds = 0,
  });

  final String id;
  final String? peerUserId;
  final String displayName;
  final String chatmail;
  final String direction;
  final String callType;
  final String status;
  final int startedAt;
  final int durationSeconds;

  factory CallHistoryEntry.fromJson(Map<String, dynamic> json) {
    return CallHistoryEntry(
      id: _asString(json['id']),
      peerUserId: json['peerUserId']?.toString(),
      displayName: _asString(json['displayName'], 'ChatX User'),
      chatmail: _asString(json['chatmail']),
      direction: _asString(json['direction'], 'outgoing'),
      callType: _asString(json['callType'], 'audio'),
      status: _asString(json['status'], 'ended'),
      startedAt: _asInt(json['startedAt']),
      durationSeconds: _asInt(json['durationSeconds']),
    );
  }
}

/// User privacy, appearance, notification, and storage settings from `/api/settings`.
class AppSettingsBundle {
  const AppSettingsBundle({
    required this.privacy,
    required this.app,
    required this.notifications,
    required this.storage,
  });

  final Map<String, dynamic> privacy;
  final Map<String, dynamic> app;
  final Map<String, dynamic> notifications;
  final Map<String, dynamic> storage;

  String get theme => _asString(app['theme'], 'system');
  bool get readReceiptsEnabled => _asBool(privacy['readReceiptsEnabled'], true);
  bool get mediaAutoDownload => _asBool(app['mediaAutoDownload'], true);

  AppSettingsBundle copyWith({
    Map<String, dynamic>? privacy,
    Map<String, dynamic>? app,
    Map<String, dynamic>? notifications,
    Map<String, dynamic>? storage,
  }) {
    return AppSettingsBundle(
      privacy: privacy ?? this.privacy,
      app: app ?? this.app,
      notifications: notifications ?? this.notifications,
      storage: storage ?? this.storage,
    );
  }

  factory AppSettingsBundle.fromJson(Map<String, dynamic> json) {
    return AppSettingsBundle(
      privacy: _asMap(json['privacy']),
      app: _asMap(json['app']),
      notifications: _asMap(json['notifications']),
      storage: _asMap(json['storage']),
    );
  }
}
