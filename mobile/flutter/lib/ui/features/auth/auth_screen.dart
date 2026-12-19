import 'dart:async';

import 'package:flutter/material.dart';

import '../../../core/theme/app_theme.dart';
import '../../core/app_view_model.dart';
import '../../core/widgets/user_avatar.dart';

enum _AuthMode { login, register, forgot }

/// Authentication views covering Sign In, Create Account, Email Verification Gate,
/// Password Reset, and Profile Onboarding.
class AuthScreen extends StatefulWidget {
  const AuthScreen({super.key, required this.viewModel});

  final AppViewModel viewModel;

  @override
  State<AuthScreen> createState() => _AuthScreenState();
}

class _AuthScreenState extends State<AuthScreen> {
  _AuthMode _mode = _AuthMode.login;
  bool _busy = false;
  bool _obscurePassword = true;

  final _emailCtrl = TextEditingController();
  final _passwordCtrl = TextEditingController();
  final _nameCtrl = TextEditingController();
  final _usernameCtrl = TextEditingController();
  final _phoneCtrl = TextEditingController();
  final _oobCodeCtrl = TextEditingController();
  final _newPwdCtrl = TextEditingController();

  String _usernameStatus = 'Your ChatMail will appear as username@chatx';
  bool? _usernameAvailable;
  Timer? _unameDebounce;

  @override
  void dispose() {
    _unameDebounce?.cancel();
    _emailCtrl.dispose();
    _passwordCtrl.dispose();
    _nameCtrl.dispose();
    _usernameCtrl.dispose();
    _phoneCtrl.dispose();
    _oobCodeCtrl.dispose();
    _newPwdCtrl.dispose();
    super.dispose();
  }

  void _onUsernameChanged(String raw) {
    _unameDebounce?.cancel();
    final val = raw.trim().toLowerCase();
    if (val.isEmpty) {
      setState(() {
        _usernameStatus = 'Your ChatMail will appear as username@chatx';
        _usernameAvailable = null;
      });
      return;
    }
    _unameDebounce = Timer(const Duration(milliseconds: 300), () async {
      try {
        final res = await widget.viewModel.repository.checkUsername(val);
        if (!mounted) return;
        final available = res['available'] == true;
        final mail = (res['chatmail'] ?? '$val@chatx').toString();
        setState(() {
          _usernameAvailable = available;
          _usernameStatus = available
              ? 'Available: $mail'
              : '$mail is already taken or reserved';
        });
      } catch (err) {
        if (!mounted) return;
        setState(() {
          _usernameAvailable = false;
          _usernameStatus = err.toString();
        });
      }
    });
  }

  Future<void> _submitSignIn() async {
    setState(() => _busy = true);
    try {
      await widget.viewModel.signIn(_emailCtrl.text, _passwordCtrl.text);
    } catch (err) {
      if (mounted) showSnack(context, err.toString(), isError: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _submitRegister() async {
    final name = _nameCtrl.text.trim();
    final username = _usernameCtrl.text.trim();
    final email = _emailCtrl.text.trim();
    final pwd = _passwordCtrl.text;
    if (name.isEmpty || username.length < 3 || email.isEmpty || pwd.length < 8) {
      showSnack(
        context,
        'Enter valid name, username (3+ chars), email & password (8+ chars).',
        isError: true,
      );
      return;
    }
    setState(() => _busy = true);
    try {
      await widget.viewModel.signUp(
        displayName: name,
        username: username,
        email: email,
        password: pwd,
        phoneNumber: _phoneCtrl.text,
      );
      if (mounted) {
        showSnack(context, 'Account created! Please verify your email.');
      }
    } catch (err) {
      if (mounted) showSnack(context, err.toString(), isError: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _submitOnboard() async {
    final name = _nameCtrl.text.trim();
    final username = _usernameCtrl.text.trim();
    if (name.isEmpty || username.length < 3) {
      showSnack(context, 'Enter your display name and username (3+ chars).', isError: true);
      return;
    }
    setState(() => _busy = true);
    try {
      await widget.viewModel.completeOnboarding(
        displayName: name,
        username: username,
        phoneNumber: _phoneCtrl.text,
      );
    } catch (err) {
      if (mounted) showSnack(context, err.toString(), isError: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final vm = widget.viewModel;
    final stage = vm.stage;

    return Scaffold(
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(20),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 440),
              child: Card(
                child: Padding(
                  padding: const EdgeInsets.all(22),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: <Widget>[
                      Row(
                        children: <Widget>[
                          Container(
                            width: 48,
                            height: 48,
                            decoration: BoxDecoration(
                              color: AppTheme.brandBlue,
                              borderRadius: BorderRadius.circular(14),
                            ),
                            child: const Icon(
                              Icons.chat_bubble_rounded,
                              color: Colors.white,
                              size: 28,
                            ),
                          ),
                          const SizedBox(width: 14),
                          const Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: <Widget>[
                                Text(
                                  'ChatX',
                                  style: TextStyle(
                                    fontSize: 24,
                                    fontWeight: FontWeight.w800,
                                  ),
                                ),
                                Text(
                                  'Fast, secure messaging, status, groups & calls',
                                  style: TextStyle(fontSize: 13),
                                ),
                              ],
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 18),
                      if (vm.bootError != null && vm.bootError!.isNotEmpty)
                        Container(
                          margin: const EdgeInsets.only(bottom: 14),
                          padding: const EdgeInsets.all(12),
                          decoration: BoxDecoration(
                            color: AppTheme.dangerRed.withValues(alpha: 0.1),
                            borderRadius: BorderRadius.circular(10),
                          ),
                          child: Row(
                            children: <Widget>[
                              Expanded(
                                child: Text(
                                  vm.bootError!,
                                  style: const TextStyle(color: AppTheme.dangerRed),
                                ),
                              ),
                              TextButton(
                                onPressed: vm.bootstrap,
                                child: const Text('Retry'),
                              ),
                            ],
                          ),
                        ),
                      if (stage == AppStage.needsVerification)
                        _buildVerifyGate(vm)
                      else if (stage == AppStage.needsOnboarding)
                        _buildOnboarding()
                      else
                        _buildUnauthenticated(),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _buildVerifyGate(AppViewModel vm) {
    final sess = vm.repository.currentAuthSession;
    final isDev = vm.publicConfig?.isDevEmulator ?? false;
    final devCode = sess?.devVerificationCode ?? '';

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: <Widget>[
        Container(
          padding: const EdgeInsets.all(12),
          decoration: BoxDecoration(
            color: AppTheme.brandBlue.withValues(alpha: 0.08),
            borderRadius: BorderRadius.circular(12),
          ),
          child: Text(
            'Verify your email address (${sess?.email ?? ''}). Tap the link in your inbox, then tap Continue below.',
          ),
        ),
        const SizedBox(height: 14),
        if (isDev) ...<Widget>[
          TextField(
            controller: _oobCodeCtrl..text = devCode.isNotEmpty && _oobCodeCtrl.text.isEmpty ? devCode : _oobCodeCtrl.text,
            decoration: const InputDecoration(labelText: 'Dev Verification Code'),
          ),
          const SizedBox(height: 12),
        ],
        FilledButton(
          onPressed: _busy
              ? null
              : () async {
                  setState(() => _busy = true);
                  try {
                    await vm.verifyAndContinue(devCode: isDev ? _oobCodeCtrl.text : null);
                  } catch (err) {
                    if (mounted) showSnack(context, err.toString(), isError: true);
                  } finally {
                    if (mounted) setState(() => _busy = false);
                  }
                },
          child: Text(_busy ? 'Checking...' : 'I Have Verified My Email'),
        ),
        const SizedBox(height: 10),
        Row(
          children: <Widget>[
            Expanded(
              child: OutlinedButton(
                onPressed: _busy
                    ? null
                    : () async {
                        try {
                          await vm.repository.resendVerificationEmail();
                          if (mounted) showSnack(context, 'Verification email sent!');
                        } catch (err) {
                          if (mounted) showSnack(context, err.toString(), isError: true);
                        }
                      },
                child: const Text('Resend Email'),
              ),
            ),
            const SizedBox(width: 8),
            TextButton(
              onPressed: _busy ? null : vm.logout,
              child: const Text('Logout'),
            ),
          ],
        ),
      ],
    );
  }

  Widget _buildOnboarding() {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: <Widget>[
        const Text(
          'Complete your ChatX profile to finish setup.',
          style: TextStyle(fontWeight: FontWeight.w600),
        ),
        const SizedBox(height: 12),
        TextField(
          controller: _nameCtrl,
          decoration: const InputDecoration(labelText: 'Display Name'),
        ),
        const SizedBox(height: 12),
        TextField(
          controller: _usernameCtrl,
          onChanged: _onUsernameChanged,
          decoration: InputDecoration(
            labelText: 'Username',
            helperText: _usernameStatus,
            helperStyle: TextStyle(
              color: _usernameAvailable == true
                  ? AppTheme.onlineGreen
                  : _usernameAvailable == false
                      ? AppTheme.dangerRed
                      : null,
            ),
          ),
        ),
        const SizedBox(height: 12),
        TextField(
          controller: _phoneCtrl,
          keyboardType: TextInputType.phone,
          decoration: const InputDecoration(labelText: 'Mobile Number (Optional)'),
        ),
        const SizedBox(height: 16),
        FilledButton(
          onPressed: _busy ? null : _submitOnboard,
          child: Text(_busy ? 'Saving...' : 'Claim ChatMail & Enter ChatX'),
        ),
      ],
    );
  }

  Widget _buildUnauthenticated() {
    if (_mode == _AuthMode.forgot) {
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: <Widget>[
          TextField(
            controller: _emailCtrl,
            keyboardType: TextInputType.emailAddress,
            decoration: const InputDecoration(labelText: 'Account Email Address'),
          ),
          const SizedBox(height: 12),
          FilledButton(
            onPressed: _busy
                ? null
                : () async {
                    setState(() => _busy = true);
                    try {
                      final res = await widget.viewModel.repository
                          .sendPasswordReset(_emailCtrl.text);
                      if (res['devResetCode'] != null) {
                        _oobCodeCtrl.text = res['devResetCode'].toString();
                      }
                      if (mounted) {
                        showSnack(context, 'Password reset link sent to your email.');
                      }
                    } catch (err) {
                      if (mounted) showSnack(context, err.toString(), isError: true);
                    } finally {
                      if (mounted) setState(() => _busy = false);
                    }
                  },
            child: const Text('Send Password Reset Link'),
          ),
          const Divider(height: 28),
          TextField(
            controller: _oobCodeCtrl,
            decoration: const InputDecoration(labelText: 'Reset Code (oobCode)'),
          ),
          const SizedBox(height: 10),
          TextField(
            controller: _newPwdCtrl,
            obscureText: true,
            decoration: const InputDecoration(labelText: 'New Password'),
          ),
          const SizedBox(height: 12),
          OutlinedButton(
            onPressed: _busy
                ? null
                : () async {
                    setState(() => _busy = true);
                    try {
                      await widget.viewModel.repository.confirmPasswordReset(
                        _oobCodeCtrl.text,
                        _newPwdCtrl.text,
                      );
                      if (mounted) {
                        showSnack(context, 'Password updated! Sign in now.');
                        setState(() => _mode = _AuthMode.login);
                      }
                    } catch (err) {
                      if (mounted) showSnack(context, err.toString(), isError: true);
                    } finally {
                      if (mounted) setState(() => _busy = false);
                    }
                  },
            child: const Text('Reset Password'),
          ),
          const SizedBox(height: 8),
          TextButton(
            onPressed: () => setState(() => _mode = _AuthMode.login),
            child: const Text('Back to Sign In'),
          ),
        ],
      );
    }

    if (_mode == _AuthMode.register) {
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: <Widget>[
          TextField(
            controller: _nameCtrl,
            decoration: const InputDecoration(labelText: 'Full Name'),
          ),
          const SizedBox(height: 12),
          TextField(
            controller: _usernameCtrl,
            onChanged: _onUsernameChanged,
            decoration: InputDecoration(
              labelText: 'Username (auto ChatMail)',
              helperText: _usernameStatus,
              helperStyle: TextStyle(
                color: _usernameAvailable == true
                    ? AppTheme.onlineGreen
                    : _usernameAvailable == false
                        ? AppTheme.dangerRed
                        : null,
              ),
            ),
          ),
          const SizedBox(height: 12),
          TextField(
            controller: _emailCtrl,
            keyboardType: TextInputType.emailAddress,
            decoration: const InputDecoration(labelText: 'Private Email Address'),
          ),
          const SizedBox(height: 12),
          TextField(
            controller: _phoneCtrl,
            keyboardType: TextInputType.phone,
            decoration: const InputDecoration(labelText: 'Mobile Number (Optional)'),
          ),
          const SizedBox(height: 12),
          TextField(
            controller: _passwordCtrl,
            obscureText: _obscurePassword,
            decoration: InputDecoration(
              labelText: 'Password (min 8 chars)',
              suffixIcon: IconButton(
                onPressed: () => setState(() => _obscurePassword = !_obscurePassword),
                icon: Icon(_obscurePassword ? Icons.visibility : Icons.visibility_off),
              ),
            ),
          ),
          const SizedBox(height: 16),
          FilledButton(
            onPressed: _busy ? null : _submitRegister,
            child: Text(_busy ? 'Creating Account...' : 'Create ChatX Account'),
          ),
          const SizedBox(height: 8),
          TextButton(
            onPressed: () => setState(() => _mode = _AuthMode.login),
            child: const Text('Already have an account? Sign In'),
          ),
        ],
      );
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: <Widget>[
        TextField(
          controller: _emailCtrl,
          keyboardType: TextInputType.emailAddress,
          decoration: const InputDecoration(labelText: 'Private Email Address'),
        ),
        const SizedBox(height: 12),
        TextField(
          controller: _passwordCtrl,
          obscureText: _obscurePassword,
          onSubmitted: (_) => _busy ? null : _submitSignIn(),
          decoration: InputDecoration(
            labelText: 'Password',
            suffixIcon: IconButton(
              onPressed: () => setState(() => _obscurePassword = !_obscurePassword),
              icon: Icon(_obscurePassword ? Icons.visibility : Icons.visibility_off),
            ),
          ),
        ),
        const SizedBox(height: 16),
        FilledButton(
          onPressed: _busy ? null : _submitSignIn,
          child: Text(_busy ? 'Signing In...' : 'Sign In to ChatX'),
        ),
        const SizedBox(height: 10),
        Wrap(
          alignment: WrapAlignment.spaceBetween,
          crossAxisAlignment: WrapCrossAlignment.center,
          spacing: 8,
          runSpacing: 8,
          children: <Widget>[
            TextButton(
              onPressed: () => setState(() => _mode = _AuthMode.forgot),
              child: const Text('Forgot Password?'),
            ),
            FilledButton.tonal(
              onPressed: () => setState(() => _mode = _AuthMode.register),
              child: const Text('Create Account'),
            ),
          ],
        ),
      ],
    );
  }
}
