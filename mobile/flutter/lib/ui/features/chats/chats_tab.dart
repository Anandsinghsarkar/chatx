import 'dart:async';

import 'package:flutter/material.dart';

import '../../../core/theme/app_theme.dart';
import '../../../domain/models/chatx_models.dart';
import '../../core/app_view_model.dart';
import '../../core/widgets/user_avatar.dart';
import '../profile/qr_modals.dart';
import '../profile/user_modals.dart';

/// Chats tab displaying search bar, filter chips, live conversations,
/// long-press batch/conversation menu, and QR scanner FAB.
class ChatsTab extends StatefulWidget {
  const ChatsTab({
    super.key,
    required this.viewModel,
    required this.onOpenConversation,
  });

  final AppViewModel viewModel;
  final void Function(Conversation conv) onOpenConversation;

  @override
  State<ChatsTab> createState() => _ChatsTabState();
}

class _ChatsTabState extends State<ChatsTab> {
  final _searchCtrl = TextEditingController();
  Timer? _searchDebounce;

  static const List<({String id, String label})> _filters = <({String id, String label})>[
    (id: 'all', label: 'All Chats'),
    (id: 'unread', label: 'Unread'),
    (id: 'favorites', label: 'Favorites'),
    (id: 'groups', label: 'Groups'),
    (id: 'archived', label: 'Archived'),
  ];

  @override
  void dispose() {
    _searchDebounce?.cancel();
    _searchCtrl.dispose();
    super.dispose();
  }

  void _onSearchChanged(String val) {
    _searchDebounce?.cancel();
    _searchDebounce = Timer(const Duration(milliseconds: 220), () {
      widget.viewModel.setChatSearch(val);
    });
  }

  Future<void> _showConvOptions(Conversation conv) async {
    await showModalBottomSheet<void>(
      context: context,
      builder: (ctx) => SafeArea(
        child: Wrap(
          children: <Widget>[
            ListTile(
              leading: const Icon(Icons.push_pin_outlined),
              title: Text(conv.isPinned ? 'Unpin Chat' : 'Pin Chat'),
              onTap: () async {
                Navigator.of(ctx).pop();
                await widget.viewModel.repository
                    .setConversationFlag(conv.id, 'pin', !conv.isPinned);
                await widget.viewModel.refreshConversations();
              },
            ),
            ListTile(
              leading: const Icon(Icons.star_outline),
              title: Text(
                conv.isFavorite ? 'Remove from Favorites' : 'Add to Favorites',
              ),
              onTap: () async {
                Navigator.of(ctx).pop();
                await widget.viewModel.repository
                    .setConversationFlag(conv.id, 'favorite', !conv.isFavorite);
                await widget.viewModel.refreshConversations();
              },
            ),
            ListTile(
              leading: const Icon(Icons.notifications_off_outlined),
              title: Text(conv.isMuted ? 'Unmute Chat' : 'Mute Chat'),
              onTap: () async {
                Navigator.of(ctx).pop();
                await widget.viewModel.repository
                    .setConversationFlag(conv.id, 'mute', !conv.isMuted);
                await widget.viewModel.refreshConversations();
              },
            ),
            ListTile(
              leading: const Icon(Icons.archive_outlined),
              title: Text(conv.isArchived ? 'Unarchive Chat' : 'Archive Chat'),
              onTap: () async {
                Navigator.of(ctx).pop();
                await widget.viewModel.repository
                    .setConversationFlag(conv.id, 'archive', !conv.isArchived);
                await widget.viewModel.refreshConversations();
              },
            ),
            ListTile(
              leading: const Icon(Icons.delete_outline, color: AppTheme.dangerRed),
              title: const Text(
                'Delete Chat',
                style: TextStyle(color: AppTheme.dangerRed),
              ),
              onTap: () async {
                Navigator.of(ctx).pop();
                await widget.viewModel.repository.deleteConversation(conv.id);
                await widget.viewModel.refreshConversations();
                if (mounted) showSnack(context, 'Chat deleted');
              },
            ),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final vm = widget.viewModel;
    final convs = vm.conversations;

    return Scaffold(
      body: RefreshIndicator(
        onRefresh: vm.refreshConversations,
        child: Column(
          children: <Widget>[
            Padding(
              padding: const EdgeInsets.fromLTRB(14, 10, 14, 6),
              child: TextField(
                controller: _searchCtrl,
                onChanged: _onSearchChanged,
                decoration: const InputDecoration(
                  prefixIcon: Icon(Icons.search),
                  hintText: 'Search name, username, or rahul@chatx...',
                ),
              ),
            ),
            SizedBox(
              height: 44,
              child: ListView.separated(
                padding: const EdgeInsets.symmetric(horizontal: 14),
                scrollDirection: Axis.horizontal,
                itemBuilder: (_, i) {
                  final f = _filters[i];
                  return ChoiceChip(
                    label: Text(f.label),
                    selected: vm.chatFilter == f.id,
                    onSelected: (_) => vm.setChatFilter(f.id),
                  );
                },
                separatorBuilder: (_, _) => const SizedBox(width: 8),
                itemCount: _filters.length,
              ),
            ),
            Expanded(
              child: convs.isEmpty
                  ? ListView(
                      children: <Widget>[
                        const SizedBox(height: 80),
                        Icon(
                          Icons.chat_bubble_outline,
                          size: 56,
                          color: Theme.of(context).colorScheme.outline,
                        ),
                        const SizedBox(height: 12),
                        const Center(
                          child: Text(
                            'No conversations here',
                            style: TextStyle(
                              fontSize: 17,
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                        ),
                        const SizedBox(height: 6),
                        const Center(
                          child: Padding(
                            padding: EdgeInsets.symmetric(horizontal: 32),
                            child: Text(
                              'Find users by ChatMail or scan a ChatX QR code to start messaging.',
                              textAlign: TextAlign.center,
                            ),
                          ),
                        ),
                        const SizedBox(height: 14),
                        Center(
                          child: FilledButton.icon(
                            onPressed: () => showFindUsersSheet(
                              context,
                              vm,
                              onOpenChat: widget.onOpenConversation,
                            ),
                            icon: const Icon(Icons.person_search),
                            label: const Text('Find Users'),
                          ),
                        ),
                      ],
                    )
                  : ListView.separated(
                      itemCount: convs.length,
                      separatorBuilder: (_, _) =>
                          const Divider(height: 1, indent: 76),
                      itemBuilder: (_, i) {
                        final conv = convs[i];
                        final typing = conv.typingUsers.isNotEmpty;
                        return ListTile(
                          leading: UserAvatar(
                            name: conv.title,
                            imageUrl: conv.avatarUrl,
                            isOnline: !conv.isGroup && (conv.peer?.isOnline ?? false),
                          ),
                          title: Row(
                            children: <Widget>[
                              if (conv.isPinned)
                                const Padding(
                                  padding: EdgeInsets.only(right: 4),
                                  child: Icon(Icons.push_pin, size: 14),
                                ),
                              if (conv.isFavorite)
                                const Padding(
                                  padding: EdgeInsets.only(right: 4),
                                  child: Icon(
                                    Icons.star,
                                    size: 14,
                                    color: Colors.amber,
                                  ),
                                ),
                              Expanded(
                                child: Text(
                                  conv.title,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: const TextStyle(fontWeight: FontWeight.w700),
                                ),
                              ),
                              Text(
                                FormatUtils.shortTime(conv.lastMessageAt),
                                style: const TextStyle(fontSize: 12),
                              ),
                            ],
                          ),
                          subtitle: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: <Widget>[
                              Text(
                                conv.subtitle,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(
                                  fontSize: 11,
                                  color: Theme.of(context).colorScheme.primary,
                                ),
                              ),
                              Row(
                                children: <Widget>[
                                  if (conv.isMuted)
                                    const Padding(
                                      padding: EdgeInsets.only(right: 4),
                                      child: Icon(Icons.volume_off, size: 14),
                                    ),
                                  Expanded(
                                    child: Text(
                                      typing
                                          ? 'Typing...'
                                          : (conv.lastMessagePreview.isNotEmpty
                                              ? conv.lastMessagePreview
                                              : 'No messages yet'),
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                      style: TextStyle(
                                        color: typing ? AppTheme.onlineGreen : null,
                                        fontWeight: typing ? FontWeight.w600 : null,
                                      ),
                                    ),
                                  ),
                                  if (conv.unreadCount > 0)
                                    Container(
                                      padding: const EdgeInsets.symmetric(
                                        horizontal: 8,
                                        vertical: 2,
                                      ),
                                      decoration: BoxDecoration(
                                        color: AppTheme.brandBlue,
                                        borderRadius: BorderRadius.circular(12),
                                      ),
                                      child: Text(
                                        '${conv.unreadCount}',
                                        style: const TextStyle(
                                          color: Colors.white,
                                          fontSize: 11,
                                          fontWeight: FontWeight.w700,
                                        ),
                                      ),
                                    ),
                                ],
                              ),
                            ],
                          ),
                          onTap: () => widget.onOpenConversation(conv),
                          onLongPress: () => _showConvOptions(conv),
                        );
                      },
                    ),
            ),
          ],
        ),
      ),
      floatingActionButton: FloatingActionButton(
        heroTag: 'qr_scan_fab',
        tooltip: 'Scan QR Code',
        onPressed: () async {
          final target = await Navigator.of(context).push<ChatUser>(
            MaterialPageRoute<ChatUser>(
              builder: (_) => QrScannerScreen(viewModel: vm),
            ),
          );
          if (target != null && context.mounted) {
            await showPublicProfileSheet(
              context,
              vm,
              userId: target.id,
              onOpenChat: widget.onOpenConversation,
            );
          }
        },
        child: const Icon(Icons.qr_code_scanner),
      ),
    );
  }
}
