import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:image_picker/image_picker.dart';
import 'package:share_plus/share_plus.dart';

import '../../../core/config/app_constants.dart';
import '../../../core/theme/app_theme.dart';
import '../../../domain/models/chatx_models.dart';
import '../../core/app_view_model.dart';
import '../../core/widgets/user_avatar.dart';
import '../profile/user_modals.dart';

/// Individual conversation view supporting realtime messages, image upload &
/// local phone storage caching, share, replies, edits, deletes, reactions,
/// stars, pins, search, disappearing messages, export, clear chat, and calls.
class ChatScreen extends StatefulWidget {
  const ChatScreen({
    super.key,
    required this.viewModel,
    required this.conversation,
  });

  final AppViewModel viewModel;
  final Conversation conversation;

  @override
  State<ChatScreen> createState() => _ChatScreenState();
}

class _ChatScreenState extends State<ChatScreen> {
  final _composerCtrl = TextEditingController();
  final _searchCtrl = TextEditingController();
  final _scrollCtrl = ScrollController();
  final _picker = ImagePicker();

  ChatMessage? _replyTarget;
  ChatMessage? _editingMsg;
  bool _searchOpen = false;
  bool _sending = false;
  bool _isTyping = false;
  Timer? _typingTimer;

  String get _convId => widget.conversation.id;

  @override
  void initState() {
    super.initState();
    widget.viewModel.setActiveConversation(_convId);
  }

  @override
  void dispose() {
    _typingTimer?.cancel();
    if (_isTyping) {
      widget.viewModel.repository.sendTyping(_convId, false);
    }
    widget.viewModel.setActiveConversation(null);
    _composerCtrl.dispose();
    _searchCtrl.dispose();
    _scrollCtrl.dispose();
    super.dispose();
  }

  void _onComposerChanged(String _) {
    if (!_isTyping) {
      _isTyping = true;
      widget.viewModel.repository.sendTyping(_convId, true);
    }
    _typingTimer?.cancel();
    _typingTimer = Timer(const Duration(seconds: 2), () {
      _isTyping = false;
      widget.viewModel.repository.sendTyping(_convId, false);
    });
  }

  Future<void> _sendText() async {
    final text = _composerCtrl.text.trim();
    if (text.isEmpty || _sending) return;

    _typingTimer?.cancel();
    if (_isTyping) {
      _isTyping = false;
      widget.viewModel.repository.sendTyping(_convId, false);
    }

    setState(() => _sending = true);
    try {
      if (_editingMsg != null) {
        await widget.viewModel.repository.editMessage(_editingMsg!.id, text);
        _editingMsg = null;
        await widget.viewModel.loadMessages(_convId);
      } else {
        await widget.viewModel.sendTextMessage(
          _convId,
          text,
          replyToMessageId: _replyTarget?.id,
        );
        _replyTarget = null;
      }
      _composerCtrl.clear();
    } catch (err) {
      if (mounted) showSnack(context, err.toString(), isError: true);
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  Future<void> _pickAndSendImage(ImageSource source) async {
    final picked = await _picker.pickImage(
      source: source,
      maxWidth: 1920,
      imageQuality: 85,
    );
    if (picked == null) return;
    setState(() => _sending = true);
    if (mounted) showSnack(context, 'Uploading and sending photo...');
    try {
      final bytes = await picked.readAsBytes();
      await widget.viewModel.sendImageMessage(
        _convId,
        bytes: bytes,
        filename: picked.name,
        replyToMessageId: _replyTarget?.id,
      );
      _replyTarget = null;
    } catch (err) {
      if (mounted) showSnack(context, err.toString(), isError: true);
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  Future<void> _shareMedia(MediaAttachment media) async {
    try {
      final file = await widget.viewModel.repository.downloadAndCacheMedia(media);
      await SharePlus.instance.share(
        ShareParams(
          files: <XFile>[XFile(file.path)],
          text: 'Shared from ChatX',
        ),
      );
    } catch (err) {
      if (mounted) showSnack(context, 'Unable to share image: $err', isError: true);
    }
  }

  Future<void> _saveMediaLocally(MediaAttachment media) async {
    try {
      await widget.viewModel.repository.downloadAndCacheMedia(media);
      if (mounted) {
        showSnack(context, 'Saved to phone internal storage!');
        setState(() {});
      }
    } catch (err) {
      if (mounted) showSnack(context, 'Could not save photo: $err', isError: true);
    }
  }

  Future<void> _showMessageActions(ChatMessage msg, bool isMe) async {
    await showModalBottomSheet<void>(
      context: context,
      builder: (ctx) => SafeArea(
        child: Padding(
          padding: const EdgeInsets.only(bottom: 12),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: <Widget>[
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 10),
                child: Row(
                  mainAxisAlignment: MainAxisAlignment.spaceEvenly,
                  children: AppConstants.reactionChoices.map((emoji) {
                    return InkWell(
                      borderRadius: BorderRadius.circular(20),
                      onTap: () async {
                        Navigator.of(ctx).pop();
                        await widget.viewModel.repository.reactMessage(msg.id, emoji);
                        await widget.viewModel.loadMessages(_convId);
                      },
                      child: Padding(
                        padding: const EdgeInsets.all(8),
                        child: Text(emoji, style: const TextStyle(fontSize: 24)),
                      ),
                    );
                  }).toList(),
                ),
              ),
              const Divider(height: 1),
              ListTile(
                leading: const Icon(Icons.reply),
                title: const Text('Reply'),
                onTap: () {
                  Navigator.of(ctx).pop();
                  setState(() {
                    _replyTarget = msg;
                    _editingMsg = null;
                  });
                },
              ),
              if (msg.body.isNotEmpty)
                ListTile(
                  leading: const Icon(Icons.copy),
                  title: const Text('Copy Text'),
                  onTap: () async {
                    Navigator.of(ctx).pop();
                    await Clipboard.setData(ClipboardData(text: msg.body));
                    if (mounted) showSnack(context, 'Copied message text');
                  },
                ),
              if (isMe && msg.type == 'text' && !msg.deletedForEveryone)
                ListTile(
                  leading: const Icon(Icons.edit),
                  title: const Text('Edit Message'),
                  onTap: () {
                    Navigator.of(ctx).pop();
                    setState(() {
                      _editingMsg = msg;
                      _replyTarget = null;
                      _composerCtrl.text = msg.body;
                    });
                  },
                ),
              ListTile(
                leading: Icon(msg.isStarred ? Icons.star : Icons.star_border),
                title: Text(msg.isStarred ? 'Unstar Message' : 'Star Message'),
                onTap: () async {
                  Navigator.of(ctx).pop();
                  await widget.viewModel.repository
                      .toggleStarMessage(msg.id, !msg.isStarred);
                  await widget.viewModel.loadMessages(_convId);
                },
              ),
              ListTile(
                leading: const Icon(Icons.push_pin_outlined),
                title: Text(msg.isPinned ? 'Unpin Message' : 'Pin Message'),
                onTap: () async {
                  Navigator.of(ctx).pop();
                  await widget.viewModel.repository
                      .togglePinMessage(_convId, msg.id, !msg.isPinned);
                  await widget.viewModel.loadMessages(_convId);
                },
              ),
              ListTile(
                leading: const Icon(Icons.forward),
                title: const Text('Forward'),
                onTap: () {
                  Navigator.of(ctx).pop();
                  _openForwardSheet(msg.id);
                },
              ),
              ListTile(
                leading: const Icon(Icons.delete_outline, color: AppTheme.dangerRed),
                title: const Text(
                  'Delete for Me',
                  style: TextStyle(color: AppTheme.dangerRed),
                ),
                onTap: () async {
                  Navigator.of(ctx).pop();
                  await widget.viewModel.repository
                      .deleteMessage(msg.id, mode: 'me');
                  await widget.viewModel.loadMessages(_convId);
                },
              ),
              if (isMe && !msg.deletedForEveryone)
                ListTile(
                  leading: const Icon(Icons.delete_forever, color: AppTheme.dangerRed),
                  title: const Text(
                    'Delete for Everyone',
                    style: TextStyle(color: AppTheme.dangerRed),
                  ),
                  onTap: () async {
                    Navigator.of(ctx).pop();
                    await widget.viewModel.repository
                        .deleteMessage(msg.id, mode: 'everyone');
                    await widget.viewModel.loadMessages(_convId);
                  },
                ),
            ],
          ),
        ),
      ),
    );
  }

  Future<void> _openForwardSheet(String messageId) async {
    final targets = widget.viewModel.conversations;
    final selected = <String>{};
    await showDialog<void>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setState) => AlertDialog(
          title: const Text('Forward Message'),
          content: SizedBox(
            width: 340,
            height: 300,
            child: ListView(
              children: targets.map((c) {
                return CheckboxListTile(
                  value: selected.contains(c.id),
                  title: Text(c.title),
                  subtitle: Text(c.subtitle),
                  onChanged: (checked) {
                    setState(() {
                      if (checked == true) {
                        selected.add(c.id);
                      } else {
                        selected.remove(c.id);
                      }
                    });
                  },
                );
              }).toList(),
            ),
          ),
          actions: <Widget>[
            TextButton(
              onPressed: () => Navigator.of(ctx).pop(),
              child: const Text('Cancel'),
            ),
            FilledButton(
              onPressed: selected.isEmpty
                  ? null
                  : () async {
                      await widget.viewModel.repository
                          .forwardMessage(messageId, selected.toList());
                      if (ctx.mounted) {
                        Navigator.of(ctx).pop();
                      }
                      if (mounted) showSnack(context, 'Forwarded!');
                    },
              child: const Text('Forward'),
            ),
          ],
        ),
      ),
    );
  }

  Future<void> _handleMenuAction(String action, Conversation conv) async {
    switch (action) {
      case 'clear':
        await widget.viewModel.repository.clearChat(_convId);
        await widget.viewModel.loadMessages(_convId);
        await widget.viewModel.refreshConversations();
        if (mounted) showSnack(context, 'Chat cleared for you');
      case 'block':
        if (conv.peer != null) {
          final blocked = conv.peer!.blockedByMe;
          if (blocked) {
            await widget.viewModel.repository.unblockUser(conv.peer!.id);
          } else {
            await widget.viewModel.repository.blockUser(conv.peer!.id);
          }
          await widget.viewModel.refreshConversations();
          if (mounted) {
            showSnack(context, blocked ? 'User unblocked' : 'User blocked');
          }
        }
      case 'export':
        final txt = await widget.viewModel.repository.exportChatTxt(_convId);
        await SharePlus.instance.share(
          ShareParams(text: txt, subject: 'ChatX Export - ${conv.title}'),
        );
      case 'favorite':
        await widget.viewModel.repository
            .setConversationFlag(_convId, 'favorite', !conv.isFavorite);
        await widget.viewModel.refreshConversations();
      case 'search':
        setState(() => _searchOpen = !_searchOpen);
      case 'disappearing':
        await _pickDisappearingTimer();
      case 'starred':
        await _showStarredModal();
    }
  }

  Future<void> _pickDisappearingTimer() async {
    final choice = await showDialog<int>(
      context: context,
      builder: (ctx) => SimpleDialog(
        title: const Text('Disappearing Messages'),
        children: <Widget>[
          SimpleDialogOption(
            onPressed: () => Navigator.of(ctx).pop(0),
            child: const Text('Off'),
          ),
          SimpleDialogOption(
            onPressed: () => Navigator.of(ctx).pop(86400),
            child: const Text('24 Hours'),
          ),
          SimpleDialogOption(
            onPressed: () => Navigator.of(ctx).pop(604800),
            child: const Text('7 Days'),
          ),
        ],
      ),
    );
    if (choice != null) {
      await widget.viewModel.repository.setDisappearingSeconds(_convId, choice);
      await widget.viewModel.refreshConversations();
      if (mounted) showSnack(context, 'Disappearing timer updated');
    }
  }

  Future<void> _showStarredModal() async {
    final list = await widget.viewModel.repository.listStarredMessages();
    if (!mounted) return;
    await showDialog<void>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text('Starred Messages (${list.length})'),
        content: SizedBox(
          width: 340,
          height: 300,
          child: list.isEmpty
              ? const Center(child: Text('No starred messages yet.'))
              : ListView.separated(
                  itemCount: list.length,
                  separatorBuilder: (_, _) => const Divider(),
                  itemBuilder: (_, i) {
                    final m = list[i];
                    return ListTile(
                      title: Text(m.senderName),
                      subtitle: Text(m.body.isNotEmpty ? m.body : 'Photo attachment'),
                      trailing: Text(
                        FormatUtils.shortTime(m.createdAt),
                        style: const TextStyle(fontSize: 11),
                      ),
                    );
                  },
                ),
        ),
        actions: <Widget>[
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(),
            child: const Text('Close'),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: widget.viewModel,
      builder: (context, _) {
        final vm = widget.viewModel;
        final conv = vm.activeConversation ?? widget.conversation;
        final messages = vm.messagesFor(_convId);
        final pinned = vm.pinnedFor(_convId);
        final meId = vm.me?.id ?? '';

        final subtitle = conv.typingUsers.isNotEmpty
            ? 'Typing...'
            : conv.isGroup
                ? '${conv.group?.memberCount ?? 0} members'
                : (conv.peer?.presenceHidden ?? false)
                    ? conv.subtitle
                    : (conv.peer?.isOnline ?? false)
                        ? 'Online'
                        : FormatUtils.lastSeen(conv.peer?.lastSeenAt);

        return Scaffold(
          appBar: AppBar(
            titleSpacing: 0,
            title: InkWell(
              onTap: () {
                if (!conv.isGroup && conv.peer != null) {
                  showPublicProfileSheet(
                    context,
                    vm,
                    userId: conv.peer!.id,
                    onOpenChat: (_) {},
                  );
                }
              },
              child: Row(
                children: <Widget>[
                  UserAvatar(
                    name: conv.title,
                    imageUrl: conv.avatarUrl,
                    radius: 18,
                    isOnline: !conv.isGroup && (conv.peer?.isOnline ?? false),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: <Widget>[
                        Text(
                          conv.title,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            fontSize: 16,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                        Text(
                          subtitle,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(fontSize: 12),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
            actions: <Widget>[
              if (!conv.isGroup && conv.peer != null) ...<Widget>[
                IconButton(
                  tooltip: 'Audio Call',
                  onPressed: () =>
                      vm.startDirectCall(conv.peer!, 'audio', conversationId: _convId),
                  icon: const Icon(Icons.call),
                ),
                IconButton(
                  tooltip: 'Video Call',
                  onPressed: () =>
                      vm.startDirectCall(conv.peer!, 'video', conversationId: _convId),
                  icon: const Icon(Icons.videocam),
                ),
              ],
              PopupMenuButton<String>(
                onSelected: (v) => _handleMenuAction(v, conv),
                itemBuilder: (_) => <PopupMenuEntry<String>>[
                  const PopupMenuItem(value: 'search', child: Text('Search Messages')),
                  PopupMenuItem(
                    value: 'favorite',
                    child: Text(conv.isFavorite ? 'Remove Favorite' : 'Add Favorite'),
                  ),
                  const PopupMenuItem(
                    value: 'disappearing',
                    child: Text('Disappearing Messages'),
                  ),
                  const PopupMenuItem(value: 'starred', child: Text('Starred Messages')),
                  const PopupMenuItem(value: 'export', child: Text('Export Chat (TXT)')),
                  const PopupMenuItem(value: 'clear', child: Text('Clear Chat')),
                  if (!conv.isGroup && conv.peer != null)
                    PopupMenuItem(
                      value: 'block',
                      child: Text(
                        conv.peer!.blockedByMe ? 'Unblock User' : 'Block User',
                        style: const TextStyle(color: AppTheme.dangerRed),
                      ),
                    ),
                ],
              ),
            ],
          ),
          body: Column(
            children: <Widget>[
              if (pinned.isNotEmpty)
                Material(
                  color: Theme.of(context).colorScheme.primaryContainer,
                  child: ListTile(
                    dense: true,
                    leading: const Icon(Icons.push_pin, size: 18),
                    title: Text(
                      '${pinned.first.senderName}: ${pinned.first.body.isNotEmpty ? pinned.first.body : 'Photo'}',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                    trailing: TextButton(
                      onPressed: () async {
                        await vm.repository
                            .togglePinMessage(_convId, pinned.first.id, false);
                        await vm.loadMessages(_convId);
                      },
                      child: const Text('Unpin'),
                    ),
                  ),
                ),
              if (_searchOpen)
                Padding(
                  padding: const EdgeInsets.all(8),
                  child: TextField(
                    controller: _searchCtrl,
                    onChanged: (q) => vm.loadMessages(_convId, query: q),
                    decoration: InputDecoration(
                      prefixIcon: const Icon(Icons.search),
                      hintText: 'Search in this conversation...',
                      suffixIcon: IconButton(
                        onPressed: () {
                          _searchCtrl.clear();
                          setState(() => _searchOpen = false);
                          vm.loadMessages(_convId);
                        },
                        icon: const Icon(Icons.close),
                      ),
                    ),
                  ),
                ),
              Expanded(
                child: messages.isEmpty
                    ? const Center(child: Text('No messages yet. Say hello!'))
                    : ListView.builder(
                        controller: _scrollCtrl,
                        padding: const EdgeInsets.symmetric(
                          horizontal: 12,
                          vertical: 10,
                        ),
                        itemCount: messages.length,
                        itemBuilder: (_, i) {
                          final msg = messages[i];
                          final isMe = msg.senderId == meId;
                          return _MessageBubble(
                            message: msg,
                            isMe: isMe,
                            isGroup: conv.isGroup,
                            repository: vm.repository,
                            onTapActions: () => _showMessageActions(msg, isMe),
                            onReact: (emoji) async {
                              await vm.repository.reactMessage(msg.id, emoji);
                              await vm.loadMessages(_convId);
                            },
                            onSaveLocal: _saveMediaLocally,
                            onShareMedia: _shareMedia,
                          );
                        },
                      ),
              ),
              if (_replyTarget != null || _editingMsg != null)
                Container(
                  color: Theme.of(context).colorScheme.surfaceContainerHighest,
                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                  child: Row(
                    children: <Widget>[
                      Icon(
                        _editingMsg != null ? Icons.edit : Icons.reply,
                        size: 18,
                      ),
                      const SizedBox(width: 8),
                      Expanded(
                        child: Text(
                          _editingMsg != null
                              ? 'Editing message'
                              : 'Replying to ${_replyTarget!.senderName}: ${_replyTarget!.body.isNotEmpty ? _replyTarget!.body : 'Photo'}',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                      IconButton(
                        onPressed: () => setState(() {
                          _replyTarget = null;
                          _editingMsg = null;
                          _composerCtrl.clear();
                        }),
                        icon: const Icon(Icons.close, size: 18),
                      ),
                    ],
                  ),
                ),
              SafeArea(
                top: false,
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(8, 6, 8, 8),
                  child: Row(
                    children: <Widget>[
                      IconButton(
                        tooltip: 'Send Photo from Gallery',
                        onPressed: _sending
                            ? null
                            : () => _pickAndSendImage(ImageSource.gallery),
                        icon: const Icon(Icons.photo_library_outlined),
                      ),
                      IconButton(
                        tooltip: 'Take Photo',
                        onPressed: _sending
                            ? null
                            : () => _pickAndSendImage(ImageSource.camera),
                        icon: const Icon(Icons.camera_alt_outlined),
                      ),
                      Expanded(
                        child: TextField(
                          controller: _composerCtrl,
                          onChanged: _onComposerChanged,
                          textInputAction: TextInputAction.send,
                          onSubmitted: (_) => _sendText(),
                          decoration: InputDecoration(
                            hintText: _editingMsg != null
                                ? 'Edit message...'
                                : 'Message on ChatX...',
                          ),
                        ),
                      ),
                      const SizedBox(width: 6),
                      FilledButton(
                        onPressed: _sending ? null : _sendText,
                        style: FilledButton.styleFrom(
                          shape: const CircleBorder(),
                          padding: const EdgeInsets.all(14),
                        ),
                        child: _sending
                            ? const SizedBox(
                                width: 18,
                                height: 18,
                                child: CircularProgressIndicator(
                                  strokeWidth: 2,
                                  color: Colors.white,
                                ),
                              )
                            : const Icon(Icons.send, size: 20),
                      ),
                    ],
                  ),
                ),
              ),
            ],
          ),
        );
      },
    );
  }
}

class _MessageBubble extends StatelessWidget {
  const _MessageBubble({
    required this.message,
    required this.isMe,
    required this.isGroup,
    required this.repository,
    required this.onTapActions,
    required this.onReact,
    required this.onSaveLocal,
    required this.onShareMedia,
  });

  final ChatMessage message;
  final bool isMe;
  final bool isGroup;
  final dynamic repository;
  final VoidCallback onTapActions;
  final ValueChanged<String> onReact;
  final ValueChanged<MediaAttachment> onSaveLocal;
  final ValueChanged<MediaAttachment> onShareMedia;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final bubbleColor = isMe
        ? AppTheme.brandBlue
        : scheme.surfaceContainerHighest;
    final textColor = isMe ? Colors.white : scheme.onSurface;
    final subColor = isMe ? Colors.white70 : scheme.onSurfaceVariant;

    return Align(
      alignment: isMe ? Alignment.centerRight : Alignment.centerLeft,
      child: GestureDetector(
        onTap: onTapActions,
        onLongPress: onTapActions,
        child: Container(
          constraints: BoxConstraints(
            maxWidth: MediaQuery.of(context).size.width * 0.78,
          ),
          margin: const EdgeInsets.symmetric(vertical: 4),
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
          decoration: BoxDecoration(
            color: bubbleColor,
            borderRadius: BorderRadius.only(
              topLeft: const Radius.circular(16),
              topRight: const Radius.circular(16),
              bottomLeft: Radius.circular(isMe ? 16 : 4),
              bottomRight: Radius.circular(isMe ? 4 : 16),
            ),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: <Widget>[
              if (isGroup && !isMe)
                Padding(
                  padding: const EdgeInsets.only(bottom: 3),
                  child: Text(
                    message.senderName,
                    style: TextStyle(
                      fontSize: 11,
                      fontWeight: FontWeight.w700,
                      color: scheme.primary,
                    ),
                  ),
                ),
              if (message.forwarded)
                Text(
                  '↪ Forwarded',
                  style: TextStyle(fontSize: 11, color: subColor),
                ),
              if (message.replyTo != null)
                Container(
                  margin: const EdgeInsets.only(bottom: 6),
                  padding: const EdgeInsets.all(6),
                  decoration: BoxDecoration(
                    color: Colors.black.withValues(alpha: 0.14),
                    borderRadius: BorderRadius.circular(8),
                  ),
                  child: Text(
                    '${message.replyTo!.senderName}: ${message.replyTo!.body}',
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 12, color: textColor),
                  ),
                ),
              if (message.type == 'image' &&
                  message.media != null &&
                  !message.deletedForEveryone)
                _BubbleImageView(
                  media: message.media!,
                  repository: repository,
                  textColor: textColor,
                  subColor: subColor,
                  onSaveLocal: onSaveLocal,
                  onShareMedia: onShareMedia,
                ),
              if (message.body.isNotEmpty)
                Text(
                  message.body,
                  style: TextStyle(fontSize: 15, color: textColor),
                ),
              const SizedBox(height: 3),
              Row(
                mainAxisSize: MainAxisSize.min,
                children: <Widget>[
                  if (message.isStarred)
                    Padding(
                      padding: const EdgeInsets.only(right: 4),
                      child: Icon(Icons.star, size: 12, color: subColor),
                    ),
                  if (message.isPinned)
                    Padding(
                      padding: const EdgeInsets.only(right: 4),
                      child: Icon(Icons.push_pin, size: 12, color: subColor),
                    ),
                  if (message.editedAt != null)
                    Padding(
                      padding: const EdgeInsets.only(right: 4),
                      child: Text(
                        'edited',
                        style: TextStyle(fontSize: 10, color: subColor),
                      ),
                    ),
                  Text(
                    FormatUtils.shortTime(message.createdAt),
                    style: TextStyle(fontSize: 10, color: subColor),
                  ),
                  if (isMe) ...<Widget>[
                    const SizedBox(width: 4),
                    Icon(
                      message.status == 'sent' ? Icons.check : Icons.done_all,
                      size: 14,
                      color: message.status == 'read'
                          ? const Color(0xFF93C5FD)
                          : subColor,
                    ),
                  ],
                ],
              ),
              if (message.reactions.isNotEmpty)
                Padding(
                  padding: const EdgeInsets.only(top: 5),
                  child: Wrap(
                    spacing: 4,
                    children: message.reactions.map((rx) {
                      return InkWell(
                        onTap: () => onReact(rx.emoji),
                        child: Container(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 7,
                            vertical: 2,
                          ),
                          decoration: BoxDecoration(
                            color: Colors.black.withValues(alpha: 0.16),
                            borderRadius: BorderRadius.circular(10),
                          ),
                          child: Text(
                            '${rx.emoji} ${rx.count}',
                            style: TextStyle(fontSize: 11, color: textColor),
                          ),
                        ),
                      );
                    }).toList(),
                  ),
                ),
            ],
          ),
        ),
      ),
    );
  }
}

class _BubbleImageView extends StatelessWidget {
  const _BubbleImageView({
    required this.media,
    required this.repository,
    required this.textColor,
    required this.subColor,
    required this.onSaveLocal,
    required this.onShareMedia,
  });

  final MediaAttachment media;
  final dynamic repository;
  final Color textColor;
  final Color subColor;
  final ValueChanged<MediaAttachment> onSaveLocal;
  final ValueChanged<MediaAttachment> onShareMedia;

  @override
  Widget build(BuildContext context) {
    return FutureBuilder<File?>(
      future: repository.getCachedMediaFile(media.id) as Future<File?>,
      builder: (context, snapshot) {
        final localFile = snapshot.data;
        if (media.expired && localFile == null) {
          return Container(
            padding: const EdgeInsets.all(10),
            margin: const EdgeInsets.only(bottom: 4),
            decoration: BoxDecoration(
              color: Colors.black.withValues(alpha: 0.15),
              borderRadius: BorderRadius.circular(10),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: <Widget>[
                Text(
                  'Image Expired',
                  style: TextStyle(fontWeight: FontWeight.w700, color: textColor),
                ),
                Text(
                  '${media.filename} · Deleted from cloud after 24h',
                  style: TextStyle(fontSize: 11, color: subColor),
                ),
              ],
            ),
          );
        }

        final imageWidget = localFile != null
            ? Image.file(
                localFile,
                width: 240,
                height: 220,
                fit: BoxFit.cover,
              )
            : (media.downloadUrl != null
                ? Image.network(
                    media.downloadUrl!,
                    width: 240,
                    height: 220,
                    fit: BoxFit.cover,
                    errorBuilder: (_, _, _) => SizedBox(
                      width: 220,
                      height: 120,
                      child: Center(
                        child: Text(
                          'Image unavailable',
                          style: TextStyle(color: subColor),
                        ),
                      ),
                    ),
                  )
                : const SizedBox.shrink());

        return Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: <Widget>[
            ClipRRect(
              borderRadius: BorderRadius.circular(10),
              child: GestureDetector(
                onTap: () {
                  showDialog<void>(
                    context: context,
                    builder: (_) => Dialog(
                      child: InteractiveViewer(
                        child: localFile != null
                            ? Image.file(localFile)
                            : Image.network(media.downloadUrl ?? ''),
                      ),
                    ),
                  );
                },
                child: imageWidget,
              ),
            ),
            const SizedBox(height: 4),
            Row(
              mainAxisSize: MainAxisSize.min,
              children: <Widget>[
                Text(
                  FormatUtils.bytes(media.sizeBytes),
                  style: TextStyle(fontSize: 11, color: subColor),
                ),
                const SizedBox(width: 8),
                InkWell(
                  onTap: () => onSaveLocal(media),
                  child: Text(
                    localFile != null ? 'Saved ✓' : 'Save',
                    style: TextStyle(
                      fontSize: 11,
                      fontWeight: FontWeight.w700,
                      color: textColor,
                    ),
                  ),
                ),
                const SizedBox(width: 10),
                InkWell(
                  onTap: () => onShareMedia(media),
                  child: Text(
                    'Share',
                    style: TextStyle(
                      fontSize: 11,
                      fontWeight: FontWeight.w700,
                      color: textColor,
                    ),
                  ),
                ),
              ],
            ),
          ],
        );
      },
    );
  }
}
