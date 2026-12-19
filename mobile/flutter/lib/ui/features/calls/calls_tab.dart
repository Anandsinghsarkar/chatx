import 'package:flutter/material.dart';

import '../../../core/theme/app_theme.dart';
import '../../../domain/models/chatx_models.dart';
import '../../core/app_view_model.dart';
import '../../core/widgets/user_avatar.dart';

/// Calls tab showing filtered call logs, callback buttons, and clear history.
class CallsTab extends StatelessWidget {
  const CallsTab({super.key, required this.viewModel});

  final AppViewModel viewModel;

  static const List<({String id, String label})> _filters = <({String id, String label})>[
    (id: 'all', label: 'All Calls'),
    (id: 'audio', label: 'Audio'),
    (id: 'video', label: 'Video'),
    (id: 'incoming', label: 'Incoming'),
    (id: 'outgoing', label: 'Outgoing'),
    (id: 'missed', label: 'Missed'),
  ];

  @override
  Widget build(BuildContext context) {
    final history = viewModel.callHistory;
    return RefreshIndicator(
      onRefresh: viewModel.refreshCallHistory,
      child: Column(
        children: <Widget>[
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 10, 12, 4),
            child: Row(
              children: <Widget>[
                const Expanded(
                  child: Text(
                    'Call History',
                    style: TextStyle(fontSize: 17, fontWeight: FontWeight.w700),
                  ),
                ),
                if (history.isNotEmpty)
                  TextButton(
                    onPressed: () async {
                      await viewModel.repository.clearCallHistory();
                      await viewModel.refreshCallHistory();
                      if (context.mounted) showSnack(context, 'Call history cleared');
                    },
                    child: const Text(
                      'Clear',
                      style: TextStyle(color: AppTheme.dangerRed),
                    ),
                  ),
              ],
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
                  selected: viewModel.callFilter == f.id,
                  onSelected: (_) => viewModel.setCallFilter(f.id),
                );
              },
              separatorBuilder: (_, _) => const SizedBox(width: 8),
              itemCount: _filters.length,
            ),
          ),
          Expanded(
            child: history.isEmpty
                ? ListView(
                    children: const <Widget>[
                      SizedBox(height: 80),
                      Icon(Icons.call_outlined, size: 52, color: Colors.grey),
                      SizedBox(height: 12),
                      Center(
                        child: Text(
                          'No calls yet',
                          style: TextStyle(fontSize: 17, fontWeight: FontWeight.w700),
                        ),
                      ),
                    ],
                  )
                : ListView.separated(
                    itemCount: history.length,
                    separatorBuilder: (_, _) => const Divider(height: 1, indent: 74),
                    itemBuilder: (_, i) {
                      final entry = history[i];
                      final isMissed =
                          entry.status == 'missed' || entry.status == 'declined';
                      final arrow = entry.direction == 'incoming' ? '↙' : '↗';
                      final dur = entry.durationSeconds > 0
                          ? ' (${FormatUtils.duration(entry.durationSeconds)})'
                          : '';
                      return ListTile(
                        leading: UserAvatar(name: entry.displayName),
                        title: Text(
                          entry.displayName,
                          style: const TextStyle(fontWeight: FontWeight.w700),
                        ),
                        subtitle: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: <Widget>[
                            Text(
                              entry.chatmail,
                              style: TextStyle(
                                fontSize: 11,
                                color: Theme.of(context).colorScheme.primary,
                              ),
                            ),
                            Text(
                              '$arrow ${entry.callType} · ${entry.status}$dur · ${FormatUtils.fullTimestamp(entry.startedAt)}',
                              style: TextStyle(
                                fontSize: 12,
                                color: isMissed
                                    ? AppTheme.dangerRed
                                    : AppTheme.onlineGreen,
                              ),
                            ),
                          ],
                        ),
                        trailing: entry.peerUserId != null
                            ? IconButton(
                                icon: Icon(
                                  entry.callType == 'video'
                                      ? Icons.videocam
                                      : Icons.call,
                                ),
                                onPressed: () => viewModel.startDirectCall(
                                  ChatUser(
                                    id: entry.peerUserId!,
                                    username: entry.chatmail.split('@').first,
                                    chatmail: entry.chatmail,
                                    displayName: entry.displayName,
                                  ),
                                  entry.callType,
                                ),
                              )
                            : null,
                      );
                    },
                  ),
          ),
        ],
      ),
    );
  }
}
