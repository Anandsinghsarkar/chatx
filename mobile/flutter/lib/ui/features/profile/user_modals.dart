import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:image_picker/image_picker.dart';
import 'package:share_plus/share_plus.dart';

import '../../../core/config/app_constants.dart';
import '../../../core/theme/app_theme.dart';
import '../../../domain/models/chatx_models.dart';
import '../../core/app_view_model.dart';
import '../../core/widgets/user_avatar.dart';
import 'qr_modals.dart';

/// Search modal to find users by name, username, or ChatMail (`user@chatx`).
Future<void> showFindUsersSheet(
  BuildContext context,
  AppViewModel viewModel, {
  required void Function(Conversation conv) onOpenChat,
}) {
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    useSafeArea: true,
    builder: (ctx) => _FindUsersSheet(
      viewModel: viewModel,
      onOpenChat: (conv) {
        Navigator.of(ctx).pop();
        onOpenChat(conv);
      },
    ),
  );
}

class _FindUsersSheet extends StatefulWidget {
  const _FindUsersSheet({
    required this.viewModel,
    required this.onOpenChat,
  });

  final AppViewModel viewModel;
  final void Function(Conversation conv) onOpenChat;

  @override
  State<_FindUsersSheet> createState() => _FindUsersSheetState();
}

class _FindUsersSheetState extends State<_FindUsersSheet> {
  final _ctrl = TextEditingController();
  List<ChatUser> _results = const <ChatUser>[];
  bool _loading = false;
  Timer? _debounce;

  @override
  void initState() {
    super.initState();
    _runSearch('');
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _ctrl.dispose();
    super.dispose();
  }

  void _onChanged(String q) {
    _debounce?.cancel();
    _debounce = Timer(const Duration(milliseconds: 240), () => _runSearch(q));
  }

  Future<void> _runSearch(String q) async {
    setState(() => _loading = true);
    try {
      final list = await widget.viewModel.repository.searchUsers(q);
      if (mounted) setState(() => _results = list);
    } catch (_) {
      // ignore transient
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return DraggableScrollableSheet(
      expand: false,
      initialChildSize: 0.78,
      maxChildSize: 0.95,
      builder: (ctx, scrollCtrl) => Column(
        children: <Widget>[
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 14, 16, 8),
            child: Row(
              children: <Widget>[
                const Expanded(
                  child: Text(
                    'Find Users on ChatX',
                    style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700),
                  ),
                ),
                IconButton(
                  onPressed: () => Navigator.of(ctx).pop(),
                  icon: const Icon(Icons.close),
                ),
              ],
            ),
          ),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
            child: TextField(
              controller: _ctrl,
              onChanged: _onChanged,
              decoration: const InputDecoration(
                prefixIcon: Icon(Icons.search),
                hintText: 'Search name, username, or rahul@chatx...',
              ),
            ),
          ),
          if (_loading) const LinearProgressIndicator(minHeight: 2),
          Expanded(
            child: _results.isEmpty && !_loading
                ? const Center(child: Text('No users found matching that search.'))
                : ListView.builder(
                    controller: scrollCtrl,
                    itemCount: _results.length,
                    itemBuilder: (_, i) {
                      final u = _results[i];
                      return ListTile(
                        leading: UserAvatar(
                          name: u.displayName,
                          imageUrl: u.avatarUrl,
                          isOnline: u.isOnline,
                        ),
                        title: Text(u.displayName),
                        subtitle: Text(u.chatmail),
                        trailing: FilledButton.tonal(
                          onPressed: () async {
                            try {
                              final conv = await widget.viewModel
                                  .openDirectChatWith(u.id);
                              widget.onOpenChat(conv);
                            } catch (err) {
                              if (ctx.mounted) {
                                showSnack(ctx, err.toString(), isError: true);
                              }
                            }
                          },
                          child: const Text('Chat'),
                        ),
                        onTap: () => showPublicProfileSheet(
                          context,
                          widget.viewModel,
                          userId: u.id,
                          onOpenChat: widget.onOpenChat,
                        ),
                      );
                    },
                  ),
          ),
        ],
      ),
    );
  }
}

/// Public profile bottom sheet (Message, Audio/Video Call, My QR, Share, Block, Report).
Future<void> showPublicProfileSheet(
  BuildContext context,
  AppViewModel viewModel, {
  required String userId,
  required void Function(Conversation conv) onOpenChat,
}) async {
  ChatUser profile;
  try {
    profile = await viewModel.repository.getUserProfile(userId);
  } catch (err) {
    if (context.mounted) showSnack(context, err.toString(), isError: true);
    return;
  }
  if (!context.mounted) return;

  final isMe = viewModel.me?.id == profile.id;
  await showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    useSafeArea: true,
    builder: (ctx) => Padding(
      padding: const EdgeInsets.all(20),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: <Widget>[
          UserAvatar(
            name: profile.displayName,
            imageUrl: profile.avatarUrl,
            radius: 40,
            isOnline: profile.isOnline,
          ),
          const SizedBox(height: 10),
          Text(
            profile.displayName,
            style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w700),
          ),
          Text('@${profile.username}'),
          Text(
            profile.chatmail,
            style: TextStyle(
              color: Theme.of(ctx).colorScheme.primary,
              fontWeight: FontWeight.w600,
            ),
          ),
          const SizedBox(height: 6),
          Text(
            profile.presenceHidden
                ? 'Status hidden'
                : profile.isOnline
                    ? 'Online now'
                    : FormatUtils.lastSeen(profile.lastSeenAt),
            style: TextStyle(
              color: profile.isOnline ? AppTheme.onlineGreen : null,
              fontSize: 12,
            ),
          ),
          const SizedBox(height: 12),
          Card(
            child: ListTile(
              title: const Text('About / Bio', style: TextStyle(fontSize: 12)),
              subtitle: Text(
                profile.bio.isNotEmpty ? profile.bio : 'No bio set',
              ),
            ),
          ),
          const SizedBox(height: 12),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            alignment: WrapAlignment.center,
            children: <Widget>[
              if (!isMe) ...<Widget>[
                FilledButton.icon(
                  onPressed: () async {
                    try {
                      final conv = await viewModel.openDirectChatWith(profile.id);
                      if (ctx.mounted) {
                        Navigator.of(ctx).pop();
                        onOpenChat(conv);
                      }
                    } catch (err) {
                      if (ctx.mounted) showSnack(ctx, err.toString(), isError: true);
                    }
                  },
                  icon: const Icon(Icons.chat),
                  label: const Text('Message'),
                ),
                FilledButton.tonalIcon(
                  onPressed: () {
                    Navigator.of(ctx).pop();
                    viewModel.startDirectCall(profile, 'audio');
                  },
                  icon: const Icon(Icons.call),
                  label: const Text('Audio Call'),
                ),
                FilledButton.tonalIcon(
                  onPressed: () {
                    Navigator.of(ctx).pop();
                    viewModel.startDirectCall(profile, 'video');
                  },
                  icon: const Icon(Icons.videocam),
                  label: const Text('Video Call'),
                ),
              ] else
                FilledButton.icon(
                  onPressed: () {
                    Navigator.of(ctx).pop();
                    showEditProfileDialog(context, viewModel);
                  },
                  icon: const Icon(Icons.edit),
                  label: const Text('Edit My Profile'),
                ),
              OutlinedButton.icon(
                onPressed: () => showMyQrDialog(ctx, profile),
                icon: const Icon(Icons.qr_code),
                label: const Text('QR Code'),
              ),
              OutlinedButton.icon(
                onPressed: () {
                  final url = AppConstants.resolveUrl(
                    profile.qrUrl ?? '/#/u/${profile.qrToken ?? profile.username}',
                  );
                  SharePlus.instance.share(
                    ShareParams(
                      text: 'Message ${profile.displayName} on ChatX (${profile.chatmail}): $url',
                      subject: '${profile.displayName} on ChatX',
                    ),
                  );
                },
                icon: const Icon(Icons.share),
                label: const Text('Share'),
              ),
              OutlinedButton(
                onPressed: () async {
                  await Clipboard.setData(ClipboardData(text: profile.chatmail));
                  if (ctx.mounted) showSnack(ctx, 'Copied ${profile.chatmail}');
                },
                child: const Text('Copy ChatMail'),
              ),
              if (!isMe) ...<Widget>[
                OutlinedButton(
                  style: OutlinedButton.styleFrom(
                    foregroundColor: AppTheme.dangerRed,
                  ),
                  onPressed: () async {
                    try {
                      if (profile.blockedByMe) {
                        await viewModel.repository.unblockUser(profile.id);
                      } else {
                        await viewModel.repository.blockUser(profile.id);
                      }
                      await viewModel.refreshConversations();
                      if (ctx.mounted) {
                        Navigator.of(ctx).pop();
                        showSnack(
                          ctx,
                          profile.blockedByMe ? 'User unblocked' : 'User blocked',
                        );
                      }
                    } catch (err) {
                      if (ctx.mounted) showSnack(ctx, err.toString(), isError: true);
                    }
                  },
                  child: Text(profile.blockedByMe ? 'Unblock User' : 'Block User'),
                ),
                TextButton(
                  onPressed: () => showReportDialog(
                    ctx,
                    viewModel,
                    reportedUserId: profile.id,
                    label: profile.chatmail,
                  ),
                  child: const Text('Report'),
                ),
              ],
            ],
          ),
        ],
      ),
    ),
  );
}

/// Report dialog for abusive users, messages, or groups.
Future<void> showReportDialog(
  BuildContext context,
  AppViewModel viewModel, {
  String? reportedUserId,
  String? reportedMessageId,
  String? reportedGroupId,
  String label = 'content',
}) async {
  var category = 'spam';
  final detailsCtrl = TextEditingController();
  await showDialog<void>(
    context: context,
    builder: (ctx) => StatefulBuilder(
      builder: (ctx, setState) => AlertDialog(
        title: Text('Report $label'),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          children: <Widget>[
            DropdownButtonFormField<String>(
              initialValue: category,
              decoration: const InputDecoration(labelText: 'Category'),
              items: const <DropdownMenuItem<String>>[
                DropdownMenuItem(value: 'spam', child: Text('Spam')),
                DropdownMenuItem(value: 'harassment', child: Text('Harassment')),
                DropdownMenuItem(value: 'impersonation', child: Text('Impersonation')),
                DropdownMenuItem(value: 'inappropriate_media', child: Text('Inappropriate media')),
                DropdownMenuItem(value: 'other', child: Text('Other')),
              ],
              onChanged: (v) {
                if (v != null) setState(() => category = v);
              },
            ),
            const SizedBox(height: 10),
            TextField(
              controller: detailsCtrl,
              maxLines: 3,
              decoration: const InputDecoration(labelText: 'Details'),
            ),
          ],
        ),
        actions: <Widget>[
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () async {
              try {
                await viewModel.repository.submitReport(
                  reportedUserId: reportedUserId,
                  reportedMessageId: reportedMessageId,
                  reportedGroupId: reportedGroupId,
                  category: category,
                  details: detailsCtrl.text,
                );
                if (ctx.mounted) {
                  Navigator.of(ctx).pop();
                  showSnack(ctx, 'Report submitted.');
                }
              } catch (err) {
                if (ctx.mounted) showSnack(ctx, err.toString(), isError: true);
              }
            },
            child: const Text('Submit'),
          ),
        ],
      ),
    ),
  );
  detailsCtrl.dispose();
}

/// Edit Profile modal supporting photo camera/gallery upload, username check, and bio.
Future<void> showEditProfileDialog(
  BuildContext context,
  AppViewModel viewModel,
) async {
  final me = viewModel.me;
  if (me == null) return;

  final nameCtrl = TextEditingController(text: me.displayName);
  final usernameCtrl = TextEditingController(text: me.username);
  final bioCtrl = TextEditingController(text: me.bio);
  final picker = ImagePicker();

  String? uploadedAvatarId;
  bool removeAvatar = false;
  bool saving = false;

  await showDialog<void>(
    context: context,
    builder: (ctx) => StatefulBuilder(
      builder: (ctx, setState) {
        Future<void> pickPhoto(ImageSource source) async {
          final picked = await picker.pickImage(
            source: source,
            maxWidth: 1200,
            imageQuality: 85,
          );
          if (picked == null) return;
          setState(() => saving = true);
          try {
            final bytes = await picked.readAsBytes();
            final mediaId = await viewModel.repository.uploadImage(
              bytes: bytes,
              filename: picked.name,
              purpose: 'avatar',
            );
            setState(() {
              uploadedAvatarId = mediaId;
              removeAvatar = false;
            });
            if (ctx.mounted) showSnack(ctx, 'Photo uploaded! Tap Save to apply.');
          } catch (err) {
            if (ctx.mounted) showSnack(ctx, err.toString(), isError: true);
          } finally {
            setState(() => saving = false);
          }
        }

        return AlertDialog(
          title: const Text('Edit Profile'),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: <Widget>[
                Row(
                  children: <Widget>[
                    UserAvatar(
                      name: nameCtrl.text,
                      imageUrl: removeAvatar ? null : me.avatarUrl,
                      radius: 30,
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Wrap(
                        spacing: 6,
                        runSpacing: 6,
                        children: <Widget>[
                          OutlinedButton.icon(
                            onPressed: saving ? null : () => pickPhoto(ImageSource.camera),
                            icon: const Icon(Icons.camera_alt, size: 16),
                            label: const Text('Camera'),
                          ),
                          OutlinedButton.icon(
                            onPressed: saving ? null : () => pickPhoto(ImageSource.gallery),
                            icon: const Icon(Icons.photo, size: 16),
                            label: const Text('Gallery'),
                          ),
                          TextButton(
                            onPressed: saving
                                ? null
                                : () => setState(() {
                                      removeAvatar = true;
                                      uploadedAvatarId = null;
                                    }),
                            child: const Text('Remove'),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: nameCtrl,
                  decoration: const InputDecoration(labelText: 'Display Name'),
                ),
                const SizedBox(height: 10),
                TextField(
                  controller: usernameCtrl,
                  decoration: const InputDecoration(labelText: 'Username (@chatx)'),
                ),
                const SizedBox(height: 10),
                TextField(
                  controller: bioCtrl,
                  maxLines: 2,
                  maxLength: 150,
                  decoration: const InputDecoration(labelText: 'About / Bio'),
                ),
              ],
            ),
          ),
          actions: <Widget>[
            TextButton(
              onPressed: saving ? null : () => Navigator.of(ctx).pop(),
              child: const Text('Cancel'),
            ),
            FilledButton(
              onPressed: saving
                  ? null
                  : () async {
                      setState(() => saving = true);
                      try {
                        await viewModel.repository.updateMyProfile(
                          displayName: nameCtrl.text,
                          username: usernameCtrl.text,
                          bio: bioCtrl.text,
                          avatarMediaId: uploadedAvatarId,
                          removeAvatar: removeAvatar,
                        );
                        await viewModel.refreshMe();
                        if (ctx.mounted) {
                          Navigator.of(ctx).pop();
                          showSnack(ctx, 'Profile updated!');
                        }
                      } catch (err) {
                        if (ctx.mounted) {
                          showSnack(ctx, err.toString(), isError: true);
                        }
                      } finally {
                        if (ctx.mounted) setState(() => saving = false);
                      }
                    },
              child: Text(saving ? 'Saving...' : 'Save Changes'),
            ),
          ],
        );
      },
    ),
  );
  nameCtrl.dispose();
  usernameCtrl.dispose();
  bioCtrl.dispose();
}
