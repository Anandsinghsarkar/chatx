import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';

import '../../../core/theme/app_theme.dart';
import '../../../domain/models/chatx_models.dart';
import '../../core/app_view_model.dart';
import '../../core/widgets/user_avatar.dart';

/// 24-hour Status Updates tab: post image status with privacy, view My Status,
/// Recent / Viewed / Muted updates, and mute/unmute users.
class StatusTab extends StatefulWidget {
  const StatusTab({super.key, required this.viewModel});

  final AppViewModel viewModel;

  @override
  State<StatusTab> createState() => _StatusTabState();
}

class _StatusTabState extends State<StatusTab> {
  final _picker = ImagePicker();

  Future<void> _openAddStatusDialog() async {
    final picked = await _picker.pickImage(
      source: ImageSource.gallery,
      maxWidth: 1920,
      imageQuality: 85,
    );
    if (picked == null || !mounted) return;
    final bytes = await picked.readAsBytes();
    if (!mounted) return;

    final captionCtrl = TextEditingController();
    var privacyMode = 'everyone';
    var posting = false;

    await showDialog<void>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setState) => AlertDialog(
          title: const Text('Post Image Status (24h)'),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: <Widget>[
                ClipRRect(
                  borderRadius: BorderRadius.circular(12),
                  child: Image.memory(bytes, height: 180, fit: BoxFit.cover),
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: captionCtrl,
                  maxLength: 200,
                  decoration: const InputDecoration(
                    labelText: 'Caption (Optional)',
                  ),
                ),
                const SizedBox(height: 8),
                DropdownButtonFormField<String>(
                  initialValue: privacyMode,
                  decoration: const InputDecoration(labelText: 'Status Privacy'),
                  items: const <DropdownMenuItem<String>>[
                    DropdownMenuItem(value: 'everyone', child: Text('Everyone')),
                    DropdownMenuItem(value: 'contacts', child: Text('My Chat Contacts Only')),
                  ],
                  onChanged: (v) {
                    if (v != null) setState(() => privacyMode = v);
                  },
                ),
              ],
            ),
          ),
          actions: <Widget>[
            TextButton(
              onPressed: posting ? null : () => Navigator.of(ctx).pop(),
              child: const Text('Cancel'),
            ),
            FilledButton(
              onPressed: posting
                  ? null
                  : () async {
                      setState(() => posting = true);
                      try {
                        await widget.viewModel.repository.createStatus(
                          bytes: bytes,
                          filename: picked.name,
                          caption: captionCtrl.text,
                          privacyMode: privacyMode,
                        );
                        await widget.viewModel.refreshStatusFeed();
                        if (ctx.mounted) {
                          Navigator.of(ctx).pop();
                        }
                        if (mounted) {
                          showSnack(context, 'Status posted (expires in 24h)');
                        }
                      } catch (err) {
                        if (ctx.mounted) showSnack(ctx, err.toString(), isError: true);
                      } finally {
                        if (ctx.mounted) setState(() => posting = false);
                      }
                    },
              child: Text(posting ? 'Posting...' : 'Post Status'),
            ),
          ],
        ),
      ),
    );
    captionCtrl.dispose();
  }

  void _openMyStatuses(List<StatusItem> items) {
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (ctx) => Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: <Widget>[
            const Text(
              'My Status Updates',
              style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700),
            ),
            const SizedBox(height: 12),
            ...items.map((s) {
              return Card(
                child: ListTile(
                  leading: s.media?.downloadUrl != null
                      ? ClipRRect(
                          borderRadius: BorderRadius.circular(8),
                          child: Image.network(
                            s.media!.downloadUrl!,
                            width: 48,
                            height: 48,
                            fit: BoxFit.cover,
                          ),
                        )
                      : const Icon(Icons.image),
                  title: Text(s.caption.isNotEmpty ? s.caption : 'Photo Status'),
                  subtitle: Text(
                    '${FormatUtils.shortTime(s.createdAt)} · ${s.viewCount} view(s)',
                  ),
                  trailing: IconButton(
                    icon: const Icon(Icons.delete_outline, color: AppTheme.dangerRed),
                    onPressed: () async {
                      await widget.viewModel.repository.deleteStatus(s.id);
                      await widget.viewModel.refreshStatusFeed();
                      if (ctx.mounted) Navigator.of(ctx).pop();
                    },
                  ),
                ),
              );
            }),
          ],
        ),
      ),
    );
  }

  void _openBucketViewer(StatusBucket bucket) {
    var idx = 0;
    showDialog<void>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setState) {
          final item = bucket.items[idx];
          widget.viewModel.repository.markStatusViewed(item.id);
          return Dialog.fullscreen(
            backgroundColor: Colors.black,
            child: SafeArea(
              child: Column(
                children: <Widget>[
                  ListTile(
                    leading: UserAvatar(
                      name: bucket.user.displayName,
                      imageUrl: bucket.user.avatarUrl,
                    ),
                    title: Text(
                      bucket.user.displayName,
                      style: const TextStyle(color: Colors.white),
                    ),
                    subtitle: Text(
                      '${idx + 1}/${bucket.items.length} · ${FormatUtils.shortTime(item.createdAt)}',
                      style: const TextStyle(color: Colors.white70),
                    ),
                    trailing: IconButton(
                      onPressed: () {
                        Navigator.of(ctx).pop();
                        widget.viewModel.refreshStatusFeed();
                      },
                      icon: const Icon(Icons.close, color: Colors.white),
                    ),
                  ),
                  Expanded(
                    child: Center(
                      child: item.media?.downloadUrl != null
                          ? Image.network(item.media!.downloadUrl!, fit: BoxFit.contain)
                          : const Text(
                              'Image expired',
                              style: TextStyle(color: Colors.white70),
                            ),
                    ),
                  ),
                  if (item.caption.isNotEmpty)
                    Padding(
                      padding: const EdgeInsets.all(14),
                      child: Text(
                        item.caption,
                        textAlign: TextAlign.center,
                        style: const TextStyle(color: Colors.white, fontSize: 16),
                      ),
                    ),
                  Padding(
                    padding: const EdgeInsets.only(bottom: 16),
                    child: Row(
                      mainAxisAlignment: MainAxisAlignment.spaceEvenly,
                      children: <Widget>[
                        TextButton(
                          onPressed: idx > 0 ? () => setState(() => idx -= 1) : null,
                          child: const Text('Previous'),
                        ),
                        FilledButton(
                          onPressed: () {
                            if (idx + 1 < bucket.items.length) {
                              setState(() => idx += 1);
                            } else {
                              Navigator.of(ctx).pop();
                              widget.viewModel.refreshStatusFeed();
                            }
                          },
                          child: Text(idx + 1 < bucket.items.length ? 'Next' : 'Done'),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
          );
        },
      ),
    );
  }

  Widget _buildBucketSection(String title, List<StatusBucket> buckets, String emptyText) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: <Widget>[
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 14, 16, 6),
          child: Text(
            title.toUpperCase(),
            style: const TextStyle(
              fontSize: 12,
              fontWeight: FontWeight.w700,
              letterSpacing: 0.6,
            ),
          ),
        ),
        if (buckets.isEmpty)
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
            child: Text(emptyText, style: const TextStyle(fontSize: 13)),
          )
        else
          ...buckets.map((b) {
            return ListTile(
              leading: Container(
                padding: const EdgeInsets.all(2),
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  border: Border.all(
                    color: b.hasUnviewed ? AppTheme.brandBlue : Colors.grey,
                    width: 2.2,
                  ),
                ),
                child: UserAvatar(
                  name: b.user.displayName,
                  imageUrl: b.user.avatarUrl,
                  radius: 22,
                ),
              ),
              title: Text(b.user.displayName),
              subtitle: Text(
                '${b.items.length} update(s) · ${FormatUtils.shortTime(b.latestAt)}',
              ),
              trailing: TextButton(
                onPressed: () async {
                  await widget.viewModel.repository
                      .setMuteStatusUser(b.user.id, !b.isMuted);
                  await widget.viewModel.refreshStatusFeed();
                },
                child: Text(b.isMuted ? 'Unmute' : 'Mute'),
              ),
              onTap: () => _openBucketViewer(b),
            );
          }),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    final vm = widget.viewModel;
    final me = vm.me;
    final feed = vm.statusFeed;

    return RefreshIndicator(
      onRefresh: vm.refreshStatusFeed,
      child: ListView(
        padding: const EdgeInsets.only(bottom: 24),
        children: <Widget>[
          Padding(
            padding: const EdgeInsets.all(14),
            child: Card(
              child: ListTile(
                leading: UserAvatar(
                  name: me?.displayName ?? 'Me',
                  imageUrl: me?.avatarUrl,
                ),
                title: const Text(
                  'My Status',
                  style: TextStyle(fontWeight: FontWeight.w700),
                ),
                subtitle: Text(
                  feed.myStatuses.isEmpty
                      ? 'Tap Add to share an image status'
                      : '${feed.myStatuses.length} active update(s) · 24h expiry',
                ),
                trailing: FilledButton.icon(
                  onPressed: _openAddStatusDialog,
                  icon: const Icon(Icons.add, size: 18),
                  label: const Text('Add'),
                ),
                onTap: () {
                  if (feed.myStatuses.isEmpty) {
                    _openAddStatusDialog();
                  } else {
                    _openMyStatuses(feed.myStatuses);
                  }
                },
              ),
            ),
          ),
          _buildBucketSection(
            'Recent Updates',
            feed.recentUpdates,
            'No new status updates.',
          ),
          _buildBucketSection(
            'Viewed Updates',
            feed.viewedUpdates,
            'No viewed updates yet.',
          ),
          _buildBucketSection(
            'Muted Updates',
            feed.mutedUpdates,
            'No muted updates.',
          ),
        ],
      ),
    );
  }
}
