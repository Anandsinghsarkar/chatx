/// Fixed production backend origin and app-level constants for ChatX Flutter.
class AppConstants {
  AppConstants._();

  static const String baseUrl = 'https://chatx-api.cyberkingapi.workers.dev';
  static const String appVersion = '2.0.0';
  static const int maxImageBytes = 5 * 1024 * 1024;
  static const Duration requestTimeout = Duration(seconds: 20);
  static const Duration uploadTimeout = Duration(seconds: 60);
  static const List<String> reactionChoices = <String>[
    '👍',
    '❤️',
    '😂',
    '😮',
    '😢',
    '🙏',
  ];

  /// Resolves relative API or media paths (e.g. `/api/media/...`) to full HTTPS URLs.
  static String resolveUrl(String pathOrUrl) {
    final trimmed = pathOrUrl.trim();
    if (trimmed.isEmpty) return baseUrl;
    if (trimmed.startsWith('http://') ||
        trimmed.startsWith('https://') ||
        trimmed.startsWith('data:') ||
        trimmed.startsWith('blob:')) {
      return trimmed;
    }
    if (trimmed.startsWith('/')) {
      return '$baseUrl$trimmed';
    }
    return '$baseUrl/$trimmed';
  }
}
