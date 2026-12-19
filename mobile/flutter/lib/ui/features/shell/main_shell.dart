import 'package:flutter/material.dart';
import 'package:share_plus/share_plus.dart';

import '../../../core/config/app_constants.dart';
import '../../../core/theme/app_theme.dart';
import '../../../domain/models/chatx_models.dart';
import '../../core/app_view_model.dart';
import '../calls/calls_tab.dart';
import '../chats/chat_screen.dart';
import '../chats/chats_tab.dart';
import '../groups/groups_tab.dart';
import '../profile/qr_modals.dart';
import '../profile/user_modals.dart';
import '../profile/you_tab.dart';
import '../settings/settings_screen.dart';
import '../status/status_tab.dart';

/// Main authenticated 5-tab shell: Chats, Status, Groups, Calls, You.
class MainShell extends StatelessWidget {
  const MainShell({super.key, required this.viewModel});

  final AppViewModel viewModel;

  void _openConversationScreen(BuildContext context, Conversation conv) {
    Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => ChatScreen(viewModel: viewModel, conversation: conv),
      ),
    );
  }

  Future<void> _openConversationById(BuildContext context, String convId) async {
    Conversation? conv;
    for (final c in viewModel.conversations) {
      if (c.id == convId) {
        conv = c;
        break;
      }
    }
    conv ??= await viewModel.repository.getConversationDetail(convId);
    if (conv != null && context.mounted) {
      _openConversationScreen(context, conv);
    }
  }

  void _handleHomeMenu(BuildContext context, String op) {
    final me = viewModel.me;
    switch (op) {
      case 'find_users':
        showFindUsersSheet(
          context,
          viewModel,
          onOpenChat: (conv) => _openConversationScreen(context, conv),
        );
      case 'new_group':
        viewModel.setTabIndex(2);
      case 'settings':
      case 'notifications':
      case 'help':
        Navigator.of(context).push(
          MaterialPageRoute<void>(
            builder: (_) => SettingsScreen(viewModel: viewModel),
          ),
        );
      case 'my_profile':
        if (me != null) {
          showPublicProfileSheet(
            context,
            viewModel,
            userId: me.id,
            onOpenChat: (conv) => _openConversationScreen(context, conv),
          );
        }
      case 'invite_friends':
        final url = AppConstants.resolveUrl(
          me?.qrUrl ?? (me?.qrToken != null ? '/#/u/${me!.qrToken}' : '/portal'),
        );
        SharePlus.instance.share(
          ShareParams(
            text: 'Join me on ChatX (${me?.chatmail ?? 'ChatX'}): $url',
            subject: 'Join me on ChatX',
          ),
        );
      case 'about':
        showAboutDialog(
          context: context,
          applicationName: 'ChatX',
          applicationVersion: 'v${AppConstants.appVersion}',
          children: const <Widget>[
            Text(
              'Fast, secure realtime messaging, 24h ephemeral photo sharing, status updates, groups, and calls powered by Cloudflare & Firebase.',
            ),
          ],
        );
    }
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: viewModel,
      builder: (context, _) {
        final tab = viewModel.tabIndex;
        final activeCall = viewModel.activeCall;
        final me = viewModel.me;

        return Scaffold(
          appBar: AppBar(
            title: const Row(
              children: <Widget>[
                Icon(Icons.chat_bubble_rounded, size: 22),
                SizedBox(width: 8),
                Text('ChatX', style: TextStyle(fontWeight: FontWeight.w800)),
              ],
            ),
            actions: <Widget>[
              IconButton(
                tooltip: 'Find Users',
                onPressed: () => showFindUsersSheet(
                  context,
                  viewModel,
                  onOpenChat: (conv) => _openConversationScreen(context, conv),
                ),
                icon: const Icon(Icons.person_search),
              ),
              if (me != null)
                IconButton(
                  tooltip: 'My QR',
                  onPressed: () => showMyQrDialog(context, me),
                  icon: const Icon(Icons.qr_code_2),
                ),
              PopupMenuButton<String>(
                onSelected: (v) => _handleHomeMenu(context, v),
                itemBuilder: (_) => const <PopupMenuEntry<String>>[
                  PopupMenuItem(value: 'new_group', child: Text('New Group')),
                  PopupMenuItem(value: 'find_users', child: Text('Find Users')),
                  PopupMenuItem(value: 'settings', child: Text('Settings')),
                  PopupMenuItem(value: 'my_profile', child: Text('My Profile')),
                  PopupMenuItem(value: 'invite_friends', child: Text('Invite Friends')),
                  PopupMenuItem(value: 'notifications', child: Text('Notifications')),
                  PopupMenuItem(value: 'help', child: Text('Help & Support')),
                  PopupMenuItem(value: 'about', child: Text('About ChatX')),
                ],
              ),
            ],
          ),
          body: Column(
            children: <Widget>[
              if (activeCall != null) _ActiveCallBanner(call: activeCall, vm: viewModel),
              Expanded(
                child: IndexedStack(
                  index: tab,
                  children: <Widget>[
                    ChatsTab(
                      viewModel: viewModel,
                      onOpenConversation: (c) => _openConversationScreen(context, c),
                    ),
                    StatusTab(viewModel: viewModel),
                    GroupsTab(
                      viewModel: viewModel,
                      onOpenGroupConversation: (cid) =>
                          _openConversationById(context, cid),
                    ),
                    CallsTab(viewModel: viewModel),
                    YouTab(viewModel: viewModel),
                  ],
                ),
              ),
            ],
          ),
          bottomNavigationBar: NavigationBar(
            selectedIndex: tab,
            onDestinationSelected: viewModel.setTabIndex,
            destinations: const <NavigationDestination>[
              NavigationDestination(
                icon: Icon(Icons.chat_bubble_outline),
                selectedIcon: Icon(Icons.chat_bubble),
                label: 'Chats',
              ),
              NavigationDestination(
                icon: Icon(Icons.amp_stories_outlined),
                selectedIcon: Icon(Icons.amp_stories),
                label: 'Status',
              ),
              NavigationDestination(
                icon: Icon(Icons.groups_outlined),
                selectedIcon: Icon(Icons.groups),
                label: 'Groups',
              ),
              NavigationDestination(
                icon: Icon(Icons.call_outlined),
                selectedIcon: Icon(Icons.call),
                label: 'Calls',
              ),
              NavigationDestination(
                icon: Icon(Icons.person_outline),
                selectedIcon: Icon(Icons.person),
                label: 'You',
              ),
            ],
          ),
        );
      },
    );
  }
}

class _ActiveCallBanner extends StatelessWidget {
  const _ActiveCallBanner({required this.call, required this.vm});

  final ActiveCallState call;
  final AppViewModel vm;

  @override
  Widget build(BuildContext context) {
    final isIncomingRinging =
        call.direction == 'incoming' && call.status == 'ringing';
    return Material(
      color: AppTheme.brandBlueDark,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
        child: Row(
          children: <Widget>[
            Icon(
              call.callType == 'video' ? Icons.videocam : Icons.call,
              color: Colors.white,
            ),
            const SizedBox(width: 10),
            Expanded(
              child: Text(
                '${call.peerName} · ${call.callType.toUpperCase()} (${call.status})',
                style: const TextStyle(
                  color: Colors.white,
                  fontWeight: FontWeight.w700,
                ),
              ),
            ),
            if (isIncomingRinging)
              Padding(
                padding: const EdgeInsets.only(right: 6),
                child: FilledButton(
                  style: FilledButton.styleFrom(
                    backgroundColor: AppTheme.onlineGreen,
                  ),
                  onPressed: vm.acceptIncomingCall,
                  child: const Text('Accept'),
                ),
              ),
            FilledButton(
              style: FilledButton.styleFrom(backgroundColor: AppTheme.dangerRed),
              onPressed: vm.declineOrEndActiveCall,
              child: Text(isIncomingRinging ? 'Decline' : 'End'),
            ),
          ],
        ),
      ),
    );
  }
}
