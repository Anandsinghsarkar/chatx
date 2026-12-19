import 'package:flutter/material.dart';

import 'core/theme/app_theme.dart';
import 'data/repositories/chatx_repository.dart';
import 'data/services/api_client.dart';
import 'data/services/firebase_auth_service.dart';
import 'data/services/local_vault_service.dart';
import 'data/services/realtime_service.dart';
import 'ui/core/app_view_model.dart';
import 'ui/features/auth/auth_screen.dart';
import 'ui/features/shell/main_shell.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();

  final authService = FirebaseAuthService();
  late final AppViewModel viewModel;
  final apiClient = ApiClient(
    authService: authService,
    onSessionExpired: () => viewModel.handleSessionExpired(),
  );
  final realtimeService = RealtimeService(
    authService: authService,
    apiClient: apiClient,
  );
  final repository = ChatxRepository(
    authService: authService,
    apiClient: apiClient,
    localVault: LocalVaultService(),
  );
  viewModel = AppViewModel(
    repository: repository,
    realtimeService: realtimeService,
  )..bootstrap();

  runApp(ChatxFlutterApp(viewModel: viewModel));
}

/// Root Flutter application widget managing Material 3 theming and auth stages.
class ChatxFlutterApp extends StatelessWidget {
  const ChatxFlutterApp({super.key, required this.viewModel});

  final AppViewModel viewModel;

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: viewModel,
      builder: (context, _) {
        final themeMode = AppTheme.themeModeFromString(viewModel.settings?.theme);
        final Widget home = switch (viewModel.stage) {
          AppStage.initializing => const _SplashScreen(),
          AppStage.authenticated => MainShell(viewModel: viewModel),
          AppStage.unauthenticated ||
          AppStage.needsVerification ||
          AppStage.needsOnboarding =>
            AuthScreen(viewModel: viewModel),
        };

        return MaterialApp(
          title: 'ChatX',
          debugShowCheckedModeBanner: false,
          theme: AppTheme.light(),
          darkTheme: AppTheme.dark(),
          themeMode: themeMode,
          home: home,
        );
      },
    );
  }
}

class _SplashScreen extends StatelessWidget {
  const _SplashScreen();

  @override
  Widget build(BuildContext context) {
    return const Scaffold(
      body: Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: <Widget>[
            Icon(Icons.chat_bubble_rounded, size: 64, color: AppTheme.brandBlue),
            SizedBox(height: 16),
            CircularProgressIndicator(),
            SizedBox(height: 12),
            Text('Connecting to ChatX...', style: TextStyle(fontWeight: FontWeight.w600)),
          ],
        ),
      ),
    );
  }
}
