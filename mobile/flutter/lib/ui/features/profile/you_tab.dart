import 'package:flutter/material.dart';
import 'package:share_plus/share_plus.dart';

import '../../../core/config/app_constants.dart';
import '../../../core/theme/app_theme.dart';
import '../../core/app_view_model.dart';
import '../../core/widgets/user_avatar.dart';
import '../admin/admin_screen.dart';
import '../profile/qr_modals.dart';
import '../profile/user_modals.dart';
import '../settings/settings_screen.dart';

/// You / Account tab showing user card, QR/Share/Edit buttons, account security,
/// privacy/settings shortcuts, and Admin Console button when authorized.
class YouTab extends StatelessWidget {
  const YouTab({super.key, required this.viewModel});

  final AppViewModel viewModel;

  Future<void> _openChangePassword(BuildContext context) async {
    final pwdCtrl = TextEditingController();
    await showDialog<void>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Change Password'),
        content: TextField(
          controller: pwdCtrl,
          obscureText: true,
          decoration: const InputDecoration(
            labelText: 'New Password (min 8 chars)',
          ),
        ),
        actions: <Widget>[
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () async {
              try {
                await viewModel.repository.changePassword(pwdCtrl.text);
                if (ctx.mounted) {
                  Navigator.of(ctx).pop();
                  showSnack(context, 'Password updated!');
                }
              } catch (err) {
                if (ctx.mounted) showSnack(ctx, err.toString(), isError: true);
              }
            },
            child: const Text('Update'),
          ),
        ],
      ),
    );
    pwdCtrl.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final me = viewModel.me;
    if (me == null) return const SizedBox.shrink();
    final firestoreConnected =
        viewModel.publicConfig?.firestoreConfigured ?? false;

    return ListView(
      padding: const EdgeInsets.all(14),
      children: <Widget>[
        Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              children: <Widget>[
                Row(
                  children: <Widget>[
                    UserAvatar(
                      name: me.displayName,
                      imageUrl: me.avatarUrl,
                      radius: 34,
                    ),
                    const SizedBox(width: 14),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: <Widget>[
                          Text(
                            me.displayName,
                            style: const TextStyle(
                              fontSize: 19,
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                          Text('@${me.username}'),
                          Text(
                            me.chatmail,
                            style: TextStyle(
                              color: Theme.of(context).colorScheme.primary,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                          if (me.bio.isNotEmpty)
                            Padding(
                              padding: const EdgeInsets.only(top: 4),
                              child: Text(
                                me.bio,
                                style: const TextStyle(fontSize: 12),
                              ),
                            ),
                        ],
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 14),
                Row(
                  children: <Widget>[
                    Expanded(
                      child: FilledButton(
                        onPressed: () => showEditProfileDialog(context, viewModel),
                        child: const Text('Edit Profile'),
                      ),
                    ),
                    const SizedBox(width: 8),
                    OutlinedButton.icon(
                      onPressed: () => showMyQrDialog(context, me),
                      icon: const Icon(Icons.qr_code, size: 18),
                      label: const Text('My QR'),
                    ),
                    const SizedBox(width: 8),
                    IconButton.outlined(
                      tooltip: 'Share Profile',
                      onPressed: () {
                        final url = AppConstants.resolveUrl(
                          me.qrUrl ?? '/#/u/${me.qrToken ?? me.username}',
                        );
                        SharePlus.instance.share(
                          ShareParams(
                            text: 'Message me on ChatX (${me.chatmail}): $url',
                            subject: '${me.displayName} on ChatX',
                          ),
                        );
                      },
                      icon: const Icon(Icons.share),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
        const SizedBox(height: 10),
        Card(
          child: Column(
            children: <Widget>[
              ListTile(
                leading: const Icon(Icons.email_outlined),
                title: const Text('Private Email'),
                subtitle: Text(me.privateEmail ?? 'Hidden'),
                trailing: Text(
                  me.emailVerified ? 'Verified' : 'Unverified',
                  style: TextStyle(
                    fontWeight: FontWeight.w700,
                    color: me.emailVerified
                        ? AppTheme.onlineGreen
                        : AppTheme.warningAmber,
                  ),
                ),
              ),
              const Divider(height: 1),
              ListTile(
                leading: const Icon(Icons.cloud_done_outlined),
                title: const Text('Cloud User Sync (Firestore)'),
                trailing: Text(
                  firestoreConnected ? 'Connected' : 'Pending',
                  style: TextStyle(
                    color: firestoreConnected ? AppTheme.onlineGreen : null,
                    fontWeight: FontWeight.w600,
                  ),
                ),
              ),
              const Divider(height: 1),
              ListTile(
                leading: const Icon(Icons.lock_outline),
                title: const Text('Change Password'),
                trailing: const Icon(Icons.chevron_right),
                onTap: () => _openChangePassword(context),
              ),
            ],
          ),
        ),
        const SizedBox(height: 10),
        Card(
          child: Column(
            children: <Widget>[
              ListTile(
                leading: const Icon(Icons.settings_outlined),
                title: const Text('Privacy, Notifications, Theme & Storage'),
                trailing: const Icon(Icons.chevron_right),
                onTap: () => Navigator.of(context).push(
                  MaterialPageRoute<void>(
                    builder: (_) => SettingsScreen(viewModel: viewModel),
                  ),
                ),
              ),
              if (me.isAdmin) ...<Widget>[
                const Divider(height: 1),
                ListTile(
                  leading: const Icon(
                    Icons.admin_panel_settings,
                    color: AppTheme.brandBlue,
                  ),
                  title: const Text(
                    'Admin & Moderation Console',
                    style: TextStyle(fontWeight: FontWeight.w700),
                  ),
                  trailing: const Icon(Icons.chevron_right),
                  onTap: () => Navigator.of(context).push(
                    MaterialPageRoute<void>(
                      builder: (_) => AdminScreen(viewModel: viewModel),
                    ),
                  ),
                ),
              ],
            ],
          ),
        ),
        const SizedBox(height: 12),
        OutlinedButton.icon(
          onPressed: () async {
            final ok = await showDialog<bool>(
              context: context,
              builder: (ctx) => AlertDialog(
                title: const Text('Logout'),
                content: const Text('Sign out of ChatX on this device?'),
                actions: <Widget>[
                  TextButton(
                    onPressed: () => Navigator.of(ctx).pop(false),
                    child: const Text('Cancel'),
                  ),
                  FilledButton(
                    onPressed: () => Navigator.of(ctx).pop(true),
                    child: const Text('Logout'),
                  ),
                ],
              ),
            );
            if (ok == true) await viewModel.logout();
          },
          icon: const Icon(Icons.logout),
          label: const Text('Logout'),
        ),
        const SizedBox(height: 8),
        TextButton(
          onPressed: () async {
            final ok = await showDialog<bool>(
              context: context,
              builder: (ctx) => AlertDialog(
                title: const Text('Delete Account Permanently'),
                content: const Text(
                  'This deletes your profile and permanently retires your ChatMail.',
                ),
                actions: <Widget>[
                  TextButton(
                    onPressed: () => Navigator.of(ctx).pop(false),
                    child: const Text('Cancel'),
                  ),
                  FilledButton(
                    style: FilledButton.styleFrom(
                      backgroundColor: AppTheme.dangerRed,
                    ),
                    onPressed: () => Navigator.of(ctx).pop(true),
                    child: const Text('Delete'),
                  ),
                ],
              ),
            );
            if (ok == true) {
              try {
                await viewModel.deleteMyAccount();
              } catch (err) {
                if (context.mounted) showSnack(context, err.toString(), isError: true);
              }
            }
          },
          child: const Text(
            'Delete Account',
            style: TextStyle(color: AppTheme.dangerRed),
          ),
        ),
      ],
    );
  }
}
