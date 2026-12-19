import 'dart:typed_data';

import 'package:chatx_flutter/core/config/app_constants.dart';
import 'package:chatx_flutter/core/theme/app_theme.dart';
import 'package:chatx_flutter/data/repositories/chatx_repository.dart';
import 'package:chatx_flutter/data/services/api_client.dart';
import 'package:chatx_flutter/data/services/firebase_auth_service.dart';
import 'package:chatx_flutter/data/services/local_vault_service.dart';
import 'package:chatx_flutter/data/services/realtime_service.dart';
import 'package:chatx_flutter/domain/models/chatx_models.dart';
import 'package:chatx_flutter/ui/core/app_view_model.dart';
import 'package:chatx_flutter/ui/features/auth/auth_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  test('PublicConfig and domain models parse backend JSON cleanly', () {
    final config = PublicConfig.fromJson(<String, dynamic>{
      'appName': 'ChatX',
      'authMode': 'firebase',
      'realtimeTransport': 'durable-objects',
      'firebase': <String, dynamic>{
        'configured': true,
        'projectId': 'cchatx',
        'apiKey': 'test-key',
        'firestore': <String, dynamic>{'configured': true},
      },
      'storage': <String, dynamic>{
        'mediaBackend': 'huggingface',
        'chatDataBackend': 'huggingface-dataset',
        'chatDataBackupEnabled': true,
        'maxImageBytes': 5242880,
      },
    });
    expect(config.appName, 'ChatX');
    expect(config.isDevEmulator, isFalse);
    expect(config.firebaseConfigured, isTrue);
    expect(config.firestoreConfigured, isTrue);
    expect(config.mediaBackend, 'huggingface');

    final user = ChatUser.fromJson(<String, dynamic>{
      'id': 'u1',
      'username': 'rahul',
      'chatmail': 'rahul@chatx',
      'displayName': 'Rahul Sharma',
      'isOnline': true,
      'role': 'admin',
    });
    expect(user.initials, 'RS');
    expect(user.isAdmin, isTrue);

    final conv = Conversation.fromJson(<String, dynamic>{
      'id': 'c1',
      'type': 'direct',
      'peer': <String, dynamic>{
        'id': 'u2',
        'username': 'priya',
        'chatmail': 'priya@chatx',
        'displayName': 'Priya',
      },
      'lastMessagePreview': 'Hello ChatX',
      'unreadCount': 2,
    });
    expect(conv.title, 'Priya');
    expect(conv.subtitle, 'priya@chatx');
    expect(conv.unreadCount, 2);

    final msg = ChatMessage.fromJson(<String, dynamic>{
      'id': 'm1',
      'conversationId': 'c1',
      'senderId': 'u1',
      'senderName': 'Rahul',
      'type': 'image',
      'body': '',
      'status': 'read',
      'createdAt': 1700000000000,
      'media': <String, dynamic>{
        'id': 'med1',
        'filename': 'pic.png',
        'mimeType': 'image/png',
        'sizeBytes': 1234,
        'downloadUrl': '/api/media/med1/download',
      },
    });
    expect(msg.media?.downloadUrl, '${AppConstants.baseUrl}/api/media/med1/download');
    expect(
      FirebaseAuthService.detectImageMime(
        Uint8List.fromList(<int>[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
        'photo.bin',
      ),
      'image/png',
    );
  });

  testWidgets('AuthScreen renders Sign In and toggles to Create Account', (
    WidgetTester tester,
  ) async {
    SharedPreferences.setMockInitialValues(<String, Object>{});
    final auth = FirebaseAuthService();
    final api = ApiClient(authService: auth);
    final rt = RealtimeService(authService: auth, apiClient: api);
    final repo = ChatxRepository(
      authService: auth,
      apiClient: api,
      localVault: LocalVaultService(),
    );
    final vm = AppViewModel(repository: repo, realtimeService: rt);

    await tester.pumpWidget(
      MaterialApp(
        theme: AppTheme.light(),
        home: AuthScreen(viewModel: vm),
      ),
    );

    expect(find.text('ChatX'), findsOneWidget);
    expect(find.text('Sign In to ChatX'), findsOneWidget);
    expect(find.text('Create Account'), findsOneWidget);

    await tester.tap(find.text('Create Account'));
    await tester.pump();

    expect(find.text('Create ChatX Account'), findsOneWidget);
    expect(find.text('Full Name'), findsOneWidget);
    vm.dispose();
  });
}
