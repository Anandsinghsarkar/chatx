import 'package:flutter/material.dart';

import '../../../core/theme/app_theme.dart';
import '../../core/app_view_model.dart';
import '../../core/widgets/user_avatar.dart';

/// Role-gated Admin & Moderation Console for managing users, reports, and jobs.
class AdminScreen extends StatefulWidget {
  const AdminScreen({super.key, required this.viewModel});

  final AppViewModel viewModel;

  @override
  State<AdminScreen> createState() => _AdminScreenState();
}

class _AdminScreenState extends State<AdminScreen> {
  final _searchCtrl = TextEditingController();
  bool _loading = true;
  Map<String, dynamic> _health = <String, dynamic>{};
  List<Map<String, dynamic>> _users = const <Map<String, dynamic>>[];
  List<Map<String, dynamic>> _reports = const <Map<String, dynamic>>[];

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _searchCtrl.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    setState(() => _loading = true);
    try {
      final results = await Future.wait(<Future<dynamic>>[
        widget.viewModel.repository.getAdminHealth(),
        widget.viewModel.repository.listAdminUsers(q: _searchCtrl.text),
        widget.viewModel.repository.listAdminReports(),
      ]);
      if (!mounted) return;
      final usersResp = results[1] as Map<String, dynamic>;
      final rawUsers = usersResp['users'];
      setState(() {
        _health = results[0] as Map<String, dynamic>;
        _users = rawUsers is List
            ? rawUsers.whereType<Map>().map((m) => Map<String, dynamic>.from(m)).toList()
            : <Map<String, dynamic>>[];
        _reports = results[2] as List<Map<String, dynamic>>;
      });
    } catch (err) {
      if (mounted) showSnack(context, err.toString(), isError: true);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final stats = _health['stats'] is Map ? _health['stats'] as Map : <String, dynamic>{};

    return Scaffold(
      appBar: AppBar(
        title: const Text('Admin Console'),
        actions: <Widget>[
          IconButton(onPressed: _load, icon: const Icon(Icons.refresh)),
        ],
      ),
      body: _loading
          ? const Center(child: CircularProgressIndicator())
          : ListView(
              padding: const EdgeInsets.all(14),
              children: <Widget>[
                Card(
                  child: Padding(
                    padding: const EdgeInsets.all(14),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: <Widget>[
                        const Text(
                          'System Health & Actions',
                          style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700),
                        ),
                        const SizedBox(height: 8),
                        Wrap(
                          spacing: 12,
                          runSpacing: 8,
                          children: <Widget>[
                            Chip(label: Text('Users: ${stats['totalUsers'] ?? _users.length}')),
                            Chip(label: Text('Messages: ${stats['totalMessages'] ?? 0}')),
                            Chip(label: Text('Reports: ${_reports.length}')),
                          ],
                        ),
                        const SizedBox(height: 10),
                        Wrap(
                          spacing: 8,
                          runSpacing: 8,
                          children: <Widget>[
                            FilledButton.tonal(
                              onPressed: () async {
                                await widget.viewModel.repository.runAdminCleanup();
                                await _load();
                                if (context.mounted) showSnack(context, 'Cleanup sweep complete');
                              },
                              child: const Text('Run 24h Cleanup'),
                            ),
                            FilledButton.tonal(
                              onPressed: () async {
                                await widget.viewModel.repository.runAdminHfSync();
                                await _load();
                                if (context.mounted) showSnack(context, 'HF sync complete');
                              },
                              child: const Text('Sync Hugging Face'),
                            ),
                          ],
                        ),
                      ],
                    ),
                  ),
                ),
                const SizedBox(height: 10),
                TextField(
                  controller: _searchCtrl,
                  onSubmitted: (_) => _load(),
                  decoration: InputDecoration(
                    prefixIcon: const Icon(Icons.search),
                    hintText: 'Search users...',
                    suffixIcon: IconButton(
                      onPressed: _load,
                      icon: const Icon(Icons.arrow_forward),
                    ),
                  ),
                ),
                const SizedBox(height: 10),
                Text(
                  'Users (${_users.length})',
                  style: const TextStyle(fontWeight: FontWeight.w700),
                ),
                ..._users.map((u) {
                  final id = (u['id'] ?? '').toString();
                  final status = (u['accountStatus'] ?? 'active').toString();
                  final suspended = status == 'suspended';
                  final isSelf = id == widget.viewModel.me?.id;
                  return Card(
                    child: ListTile(
                      title: Text((u['displayName'] ?? u['chatmail'] ?? id).toString()),
                      subtitle: Text('${u['chatmail']} · $status · ${u['role']}'),
                      trailing: isSelf
                          ? const Chip(label: Text('You'))
                          : PopupMenuButton<String>(
                              onSelected: (op) async {
                                if (op == 'suspend') {
                                  await widget.viewModel.repository.setAdminUserSuspension(
                                    id,
                                    suspended: !suspended,
                                    reason: 'Admin action',
                                  );
                                } else if (op == 'revoke') {
                                  await widget.viewModel.repository
                                      .revokeAdminUserSessions(id);
                                } else if (op == 'delete') {
                                  await widget.viewModel.repository.deleteAdminUser(id);
                                }
                                await _load();
                              },
                              itemBuilder: (_) => <PopupMenuEntry<String>>[
                                PopupMenuItem(
                                  value: 'suspend',
                                  child: Text(suspended ? 'Unsuspend' : 'Suspend'),
                                ),
                                const PopupMenuItem(
                                  value: 'revoke',
                                  child: Text('Force Logout'),
                                ),
                                const PopupMenuItem(
                                  value: 'delete',
                                  child: Text(
                                    'Delete Account',
                                    style: TextStyle(color: AppTheme.dangerRed),
                                  ),
                                ),
                              ],
                            ),
                    ),
                  );
                }),
                const SizedBox(height: 12),
                Text(
                  'Reports (${_reports.length})',
                  style: const TextStyle(fontWeight: FontWeight.w700),
                ),
                ..._reports.map((rep) {
                  final rid = (rep['id'] ?? '').toString();
                  return Card(
                    child: ListTile(
                      title: Text((rep['category'] ?? 'Report').toString()),
                      subtitle: Text('${rep['details'] ?? ''}\nStatus: ${rep['status']}'),
                      trailing: TextButton(
                        onPressed: () async {
                          await widget.viewModel.repository
                              .updateAdminReport(rid, 'resolved');
                          await _load();
                        },
                        child: const Text('Resolve'),
                      ),
                    ),
                  );
                }),
              ],
            ),
    );
  }
}
