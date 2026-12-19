import 'package:flutter/material.dart';

import '../../../domain/models/chatx_models.dart';
import '../../core/app_view_model.dart';
import '../../core/widgets/user_avatar.dart';

/// Full-screen Settings page for Privacy, Appearance, Notifications,
/// Blocked Users, and Local Phone Media Cache.
class SettingsScreen extends StatefulWidget {
  const SettingsScreen({super.key, required this.viewModel});

  final AppViewModel viewModel;

  @override
  State<SettingsScreen> createState() => _SettingsScreenState();
}

class _SettingsScreenState extends State<SettingsScreen> {
  List<ChatUser> _blocked = const <ChatUser>[];
  ({int count, int totalBytes}) _localStats = (count: 0, totalBytes: 0);

  @override
  void initState() {
    super.initState();
    _loadExtras();
  }

  Future<void> _loadExtras() async {
    await widget.viewModel.refreshSettings();
    final results = await Future.wait(<Future<dynamic>>[
      widget.viewModel.repository.listBlockedUsers().catchError((_) => <ChatUser>[]),
      widget.viewModel.repository.getLocalMediaStats().catchError((_) => (count: 0, totalBytes: 0)),
    ]);
    if (!mounted) return;
    setState(() {
      _blocked = results[0] as List<ChatUser>;
      _localStats = results[1] as ({int count, int totalBytes});
    });
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: widget.viewModel,
      builder: (context, _) {
        final vm = widget.viewModel;
        final s = vm.settings;
        if (s == null) {
          return Scaffold(
            appBar: AppBar(title: const Text('Settings')),
            body: const Center(child: CircularProgressIndicator()),
          );
        }

        final privacy = s.privacy;
        final app = s.app;
        final notifs = s.notifications;
        final storage = s.storage;

        return Scaffold(
          appBar: AppBar(title: const Text('Settings')),
          body: ListView(
            padding: const EdgeInsets.all(14),
            children: <Widget>[
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(14),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: <Widget>[
                      const Text(
                        'Appearance',
                        style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700),
                      ),
                      const SizedBox(height: 10),
                      DropdownButtonFormField<String>(
                        initialValue: (app['theme'] ?? 'system').toString(),
                        decoration: const InputDecoration(labelText: 'App Theme'),
                        items: const <DropdownMenuItem<String>>[
                          DropdownMenuItem(value: 'system', child: Text('System Default')),
                          DropdownMenuItem(value: 'light', child: Text('Light Theme')),
                          DropdownMenuItem(value: 'dark', child: Text('Dark Theme')),
                        ],
                        onChanged: (v) async {
                          if (v != null) {
                            await vm.updateAppSettings(<String, dynamic>{'theme': v});
                          }
                        },
                      ),
                      const SizedBox(height: 10),
                      SwitchListTile(
                        contentPadding: EdgeInsets.zero,
                        title: const Text('Auto-download Photos to Phone'),
                        value: app['mediaAutoDownload'] != false,
                        onChanged: (val) => vm.updateAppSettings(
                          <String, dynamic>{'mediaAutoDownload': val},
                        ),
                      ),
                    ],
                  ),
                ),
              ),
              const SizedBox(height: 10),
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(14),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: <Widget>[
                      const Text(
                        'Privacy',
                        style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700),
                      ),
                      const SizedBox(height: 8),
                      DropdownButtonFormField<String>(
                        initialValue:
                            (privacy['lastSeenVisibility'] ?? 'everyone').toString(),
                        decoration: const InputDecoration(labelText: 'Last Seen Visibility'),
                        items: const <DropdownMenuItem<String>>[
                          DropdownMenuItem(value: 'everyone', child: Text('Everyone')),
                          DropdownMenuItem(value: 'contacts', child: Text('Contacts')),
                          DropdownMenuItem(value: 'nobody', child: Text('Nobody')),
                        ],
                        onChanged: (v) {
                          if (v != null) {
                            vm.updatePrivacy(
                              <String, dynamic>{'lastSeenVisibility': v},
                            );
                          }
                        },
                      ),
                      const SizedBox(height: 10),
                      SwitchListTile(
                        contentPadding: EdgeInsets.zero,
                        title: const Text('Read Receipts'),
                        value: privacy['readReceiptsEnabled'] != false,
                        onChanged: (v) => vm.updatePrivacy(
                          <String, dynamic>{'readReceiptsEnabled': v},
                        ),
                      ),
                      const SizedBox(height: 6),
                      Text(
                        'Blocked Users (${_blocked.length})',
                        style: const TextStyle(fontWeight: FontWeight.w600),
                      ),
                      if (_blocked.isEmpty)
                        const Padding(
                          padding: EdgeInsets.only(top: 4),
                          child: Text('No blocked users.'),
                        )
                      else
                        ..._blocked.map((b) {
                          return ListTile(
                            dense: true,
                            contentPadding: EdgeInsets.zero,
                            title: Text(b.displayName),
                            subtitle: Text(b.chatmail),
                            trailing: TextButton(
                              onPressed: () async {
                                await vm.repository.unblockUser(b.id);
                                await _loadExtras();
                              },
                              child: const Text('Unblock'),
                            ),
                          );
                        }),
                    ],
                  ),
                ),
              ),
              const SizedBox(height: 10),
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(14),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: <Widget>[
                      const Text(
                        'Notifications',
                        style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700),
                      ),
                      SwitchListTile(
                        contentPadding: EdgeInsets.zero,
                        title: const Text('Message Notifications'),
                        value: notifs['messageNotifications'] != false,
                        onChanged: (v) => vm.updateNotifications(
                          <String, dynamic>{'messageNotifications': v},
                        ),
                      ),
                      SwitchListTile(
                        contentPadding: EdgeInsets.zero,
                        title: const Text('Group Notifications'),
                        value: notifs['groupNotifications'] != false,
                        onChanged: (v) => vm.updateNotifications(
                          <String, dynamic>{'groupNotifications': v},
                        ),
                      ),
                      SwitchListTile(
                        contentPadding: EdgeInsets.zero,
                        title: const Text('Call Notifications'),
                        value: notifs['callNotifications'] != false,
                        onChanged: (v) => vm.updateNotifications(
                          <String, dynamic>{'callNotifications': v},
                        ),
                      ),
                    ],
                  ),
                ),
              ),
              const SizedBox(height: 10),
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(14),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: <Widget>[
                      const Text(
                        'Storage & Data (24h Cloud + Local Phone Cache)',
                        style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700),
                      ),
                      const SizedBox(height: 8),
                      ListTile(
                        contentPadding: EdgeInsets.zero,
                        title: const Text('Phone Saved Media Cache'),
                        trailing: Text(
                          '${_localStats.count} files (${FormatUtils.bytes(_localStats.totalBytes)})',
                        ),
                      ),
                      ListTile(
                        contentPadding: EdgeInsets.zero,
                        title: const Text('Sent Messages'),
                        trailing: Text('${storage['sentMessagesCount'] ?? 0}'),
                      ),
                      OutlinedButton.icon(
                        onPressed: () async {
                          await vm.repository.clearLocalCache();
                          await _loadExtras();
                          if (context.mounted) {
                            showSnack(context, 'Local media cache cleared');
                          }
                        },
                        icon: const Icon(Icons.cleaning_services_outlined),
                        label: const Text('Clear Local Media Cache'),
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
