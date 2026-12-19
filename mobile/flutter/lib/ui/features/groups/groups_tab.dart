import 'dart:async';

import 'package:flutter/material.dart';

import '../../../core/theme/app_theme.dart';
import '../../core/app_view_model.dart';
import '../../core/widgets/user_avatar.dart';

/// Groups tab: My Groups, Pending Invitations, Search Groups, Create Group,
/// Group Info & Member Management.
class GroupsTab extends StatefulWidget {
  const GroupsTab({
    super.key,
    required this.viewModel,
    required this.onOpenGroupConversation,
  });

  final AppViewModel viewModel;
  final Future<void> Function(String convId) onOpenGroupConversation;

  @override
  State<GroupsTab> createState() => _GroupsTabState();
}

class _GroupsTabState extends State<GroupsTab> {
  final _searchCtrl = TextEditingController();
  Timer? _debounce;

  @override
  void dispose() {
    _debounce?.cancel();
    _searchCtrl.dispose();
    super.dispose();
  }

  Future<void> _openCreateGroupDialog() async {
    final nameCtrl = TextEditingController();
    final descCtrl = TextEditingController();
    final inviteCtrl = TextEditingController();
    var whoCanSend = 'all';
    var busy = false;

    await showDialog<void>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setState) => AlertDialog(
          title: const Text('Create New Group'),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: <Widget>[
                TextField(
                  controller: nameCtrl,
                  decoration: const InputDecoration(labelText: 'Group Name'),
                ),
                const SizedBox(height: 10),
                TextField(
                  controller: descCtrl,
                  maxLines: 2,
                  decoration: const InputDecoration(labelText: 'Description'),
                ),
                const SizedBox(height: 10),
                TextField(
                  controller: inviteCtrl,
                  decoration: const InputDecoration(
                    labelText: 'Invite Users (comma-separated ChatMails)',
                  ),
                ),
                const SizedBox(height: 10),
                DropdownButtonFormField<String>(
                  initialValue: whoCanSend,
                  decoration: const InputDecoration(labelText: 'Who Can Send'),
                  items: const <DropdownMenuItem<String>>[
                    DropdownMenuItem(value: 'all', child: Text('All Members')),
                    DropdownMenuItem(value: 'admins', child: Text('Admins Only')),
                  ],
                  onChanged: (v) {
                    if (v != null) setState(() => whoCanSend = v);
                  },
                ),
              ],
            ),
          ),
          actions: <Widget>[
            TextButton(
              onPressed: busy ? null : () => Navigator.of(ctx).pop(),
              child: const Text('Cancel'),
            ),
            FilledButton(
              onPressed: busy
                  ? null
                  : () async {
                      if (nameCtrl.text.trim().isEmpty) return;
                      setState(() => busy = true);
                      try {
                        final memberIds = <String>[];
                        final raw = inviteCtrl.text.trim();
                        if (raw.isNotEmpty) {
                          for (final token in raw
                              .split(',')
                              .map((e) => e.trim())
                              .where((e) => e.isNotEmpty)) {
                            final users = await widget.viewModel.repository
                                .searchUsers(token, limit: 3);
                            if (users.isNotEmpty) memberIds.add(users.first.id);
                          }
                        }
                        final group = await widget.viewModel.repository.createGroup(
                          name: nameCtrl.text,
                          description: descCtrl.text,
                          memberUserIds: memberIds,
                          whoCanSend: whoCanSend,
                        );
                        await widget.viewModel.refreshGroups();
                        await widget.viewModel.refreshConversations();
                        if (ctx.mounted) {
                          Navigator.of(ctx).pop();
                        }
                        if (mounted) {
                          showSnack(context, 'Group created!');
                        }
                        if (group.conversationId != null) {
                          await widget.onOpenGroupConversation(
                            group.conversationId!,
                          );
                        }
                      } catch (err) {
                        if (ctx.mounted) showSnack(ctx, err.toString(), isError: true);
                      } finally {
                        if (ctx.mounted) setState(() => busy = false);
                      }
                    },
              child: Text(busy ? 'Creating...' : 'Create Group'),
            ),
          ],
        ),
      ),
    );
    nameCtrl.dispose();
    descCtrl.dispose();
    inviteCtrl.dispose();
  }

  Future<void> _openGroupInfo(String groupId) async {
    try {
      final group = await widget.viewModel.repository.getGroupDetail(groupId);
      if (!mounted) return;
      final addCtrl = TextEditingController();

      await showModalBottomSheet<void>(
        context: context,
        isScrollControlled: true,
        useSafeArea: true,
        builder: (ctx) => Padding(
          padding: const EdgeInsets.all(16),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: <Widget>[
              UserAvatar(name: group.name, imageUrl: group.avatarUrl, radius: 34),
              const SizedBox(height: 8),
              Text(
                group.name,
                style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w700),
              ),
              if (group.description.isNotEmpty)
                Padding(
                  padding: const EdgeInsets.only(top: 4),
                  child: Text(group.description),
                ),
              const SizedBox(height: 8),
              Text('${group.memberCount} members · Role: ${group.myRole}'),
              const Divider(height: 20),
              if (group.isAdmin)
                Row(
                  children: <Widget>[
                    Expanded(
                      child: TextField(
                        controller: addCtrl,
                        decoration: const InputDecoration(
                          labelText: 'Add member by username/ChatMail',
                        ),
                      ),
                    ),
                    const SizedBox(width: 8),
                    FilledButton(
                      onPressed: () async {
                        final q = addCtrl.text.trim();
                        if (q.isEmpty) return;
                        try {
                          final users = await widget.viewModel.repository
                              .searchUsers(q, limit: 3);
                          if (users.isEmpty) {
                            if (ctx.mounted) showSnack(ctx, 'User not found', isError: true);
                            return;
                          }
                          await widget.viewModel.repository
                              .addOrInviteGroupMember(group.id, users.first.id);
                          await widget.viewModel.refreshGroups();
                          if (ctx.mounted) {
                            Navigator.of(ctx).pop();
                          }
                          if (mounted) showSnack(context, 'Member added!');
                        } catch (err) {
                          if (ctx.mounted) showSnack(ctx, err.toString(), isError: true);
                        }
                      },
                      child: const Text('Add'),
                    ),
                  ],
                ),
              const SizedBox(height: 10),
              Flexible(
                child: ListView(
                  shrinkWrap: true,
                  children: group.members.map((m) {
                    return ListTile(
                      dense: true,
                      leading: UserAvatar(
                        name: m.displayName,
                        imageUrl: m.avatarUrl,
                        radius: 18,
                      ),
                      title: Text(m.displayName),
                      subtitle: Text('${m.chatmail} · ${m.role}'),
                      trailing: group.isAdmin &&
                              m.userId != widget.viewModel.me?.id
                          ? IconButton(
                              icon: const Icon(Icons.person_remove,
                                  color: AppTheme.dangerRed),
                              onPressed: () async {
                                await widget.viewModel.repository
                                    .removeGroupMember(group.id, m.userId);
                                await widget.viewModel.refreshGroups();
                                if (ctx.mounted) Navigator.of(ctx).pop();
                              },
                            )
                          : null,
                    );
                  }).toList(),
                ),
              ),
              const SizedBox(height: 10),
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceEvenly,
                children: <Widget>[
                  OutlinedButton(
                    onPressed: () async {
                      await widget.viewModel.repository.leaveGroup(group.id);
                      await widget.viewModel.refreshGroups();
                      await widget.viewModel.refreshConversations();
                      if (ctx.mounted) Navigator.of(ctx).pop();
                    },
                    child: const Text('Leave Group'),
                  ),
                  if (group.myRole == 'owner')
                    FilledButton(
                      style: FilledButton.styleFrom(
                        backgroundColor: AppTheme.dangerRed,
                      ),
                      onPressed: () async {
                        await widget.viewModel.repository.deleteGroup(group.id);
                        await widget.viewModel.refreshGroups();
                        await widget.viewModel.refreshConversations();
                        if (ctx.mounted) Navigator.of(ctx).pop();
                      },
                      child: const Text('Delete Group'),
                    ),
                ],
              ),
            ],
          ),
        ),
      );
      addCtrl.dispose();
    } catch (err) {
      if (mounted) showSnack(context, err.toString(), isError: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final vm = widget.viewModel;
    final groups = vm.groups;
    final invitations = vm.groupInvitations;

    return Scaffold(
      body: RefreshIndicator(
        onRefresh: () => vm.refreshGroups(query: _searchCtrl.text),
        child: ListView(
          padding: const EdgeInsets.only(bottom: 84),
          children: <Widget>[
            Padding(
              padding: const EdgeInsets.fromLTRB(14, 10, 14, 6),
              child: TextField(
                controller: _searchCtrl,
                onChanged: (q) {
                  _debounce?.cancel();
                  _debounce = Timer(
                    const Duration(milliseconds: 220),
                    () => vm.refreshGroups(query: q),
                  );
                },
                decoration: const InputDecoration(
                  prefixIcon: Icon(Icons.search),
                  hintText: 'Search groups...',
                ),
              ),
            ),
            if (invitations.isNotEmpty) ...<Widget>[
              const Padding(
                padding: EdgeInsets.fromLTRB(16, 10, 16, 6),
                child: Text(
                  'GROUP INVITATIONS',
                  style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700),
                ),
              ),
              ...invitations.map((inv) {
                return Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 4),
                  child: Card(
                    child: ListTile(
                      title: Text(inv.groupName),
                      subtitle: Text(
                        'Invited by ${inv.invitedByName} (${inv.invitedByChatmail})',
                      ),
                      trailing: Wrap(
                        spacing: 6,
                        children: <Widget>[
                          TextButton(
                            onPressed: () async {
                              await vm.repository.respondGroupInvitation(inv.id, false);
                              await vm.refreshGroups();
                            },
                            child: const Text('Decline'),
                          ),
                          FilledButton(
                            onPressed: () async {
                              await vm.repository.respondGroupInvitation(inv.id, true);
                              await vm.refreshGroups();
                              await vm.refreshConversations();
                            },
                            child: const Text('Accept'),
                          ),
                        ],
                      ),
                    ),
                  ),
                );
              }),
            ],
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 12, 16, 6),
              child: Text(
                'MY GROUPS (${groups.length})',
                style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w700),
              ),
            ),
            if (groups.isEmpty)
              const Padding(
                padding: EdgeInsets.all(32),
                child: Center(
                  child: Text('No groups yet. Tap + New Group to create one.'),
                ),
              )
            else
              ...groups.map((g) {
                return ListTile(
                  leading: UserAvatar(name: g.name, imageUrl: g.avatarUrl),
                  title: Row(
                    children: <Widget>[
                      Expanded(
                        child: Text(
                          g.name,
                          style: const TextStyle(fontWeight: FontWeight.w700),
                        ),
                      ),
                      Text(
                        g.myRole,
                        style: TextStyle(
                          fontSize: 12,
                          color: Theme.of(context).colorScheme.primary,
                        ),
                      ),
                    ],
                  ),
                  subtitle: Text('${g.memberCount} member(s) · ${g.description}'),
                  trailing: IconButton(
                    icon: const Icon(Icons.info_outline),
                    onPressed: () => _openGroupInfo(g.id),
                  ),
                  onTap: () {
                    if (g.conversationId != null) {
                      widget.onOpenGroupConversation(g.conversationId!);
                    }
                  },
                );
              }),
          ],
        ),
      ),
      floatingActionButton: FloatingActionButton.extended(
        heroTag: 'new_group_fab',
        onPressed: _openCreateGroupDialog,
        icon: const Icon(Icons.group_add),
        label: const Text('New Group'),
      ),
    );
  }
}
