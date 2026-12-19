import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:mobile_scanner/mobile_scanner.dart';
import 'package:qr_flutter/qr_flutter.dart';
import 'package:share_plus/share_plus.dart';

import '../../../core/config/app_constants.dart';
import '../../../domain/models/chatx_models.dart';
import '../../core/app_view_model.dart';
import '../../core/widgets/user_avatar.dart';

/// Displays the signed-in user's (or another profile's) shareable ChatX QR card.
Future<void> showMyQrDialog(BuildContext context, ChatUser user) {
  final qrPayload = AppConstants.resolveUrl(
    user.qrUrl ?? '/#/u/${user.qrToken ?? user.username}',
  );
  return showDialog<void>(
    context: context,
    builder: (ctx) => AlertDialog(
      title: const Text('My ChatX QR'),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        children: <Widget>[
          Text(
            user.displayName,
            style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w700),
          ),
          Text(
            user.chatmail,
            style: TextStyle(
              color: Theme.of(ctx).colorScheme.primary,
              fontWeight: FontWeight.w600,
            ),
          ),
          const SizedBox(height: 14),
          Container(
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(
              color: Colors.white,
              borderRadius: BorderRadius.circular(16),
              border: Border.all(color: Colors.black12),
            ),
            child: QrImageView(
              data: qrPayload,
              version: QrVersions.auto,
              size: 200,
              backgroundColor: Colors.white,
            ),
          ),
          const SizedBox(height: 10),
          SelectableText(
            qrPayload,
            textAlign: TextAlign.center,
            style: const TextStyle(fontSize: 11),
          ),
        ],
      ),
      actions: <Widget>[
        TextButton.icon(
          onPressed: () async {
            await Clipboard.setData(ClipboardData(text: user.chatmail));
            if (ctx.mounted) showSnack(ctx, 'Copied ${user.chatmail}');
          },
          icon: const Icon(Icons.copy, size: 18),
          label: const Text('Copy ChatMail'),
        ),
        FilledButton.icon(
          onPressed: () {
            SharePlus.instance.share(
              ShareParams(
                text: 'Message me on ChatX (${user.chatmail}): $qrPayload',
                subject: '${user.displayName} on ChatX',
              ),
            );
          },
          icon: const Icon(Icons.share, size: 18),
          label: const Text('Share'),
        ),
      ],
    ),
  );
}

/// Live camera QR code scanner with manual code / ChatMail fallback.
class QrScannerScreen extends StatefulWidget {
  const QrScannerScreen({super.key, required this.viewModel});

  final AppViewModel viewModel;

  @override
  State<QrScannerScreen> createState() => _QrScannerScreenState();
}

class _QrScannerScreenState extends State<QrScannerScreen> {
  final MobileScannerController _scannerController = MobileScannerController();
  final _manualCtrl = TextEditingController();
  bool _resolving = false;

  @override
  void dispose() {
    _scannerController.dispose();
    _manualCtrl.dispose();
    super.dispose();
  }

  Future<void> _resolveAndReturn(String rawCode) async {
    if (_resolving || rawCode.trim().isEmpty) return;
    setState(() => _resolving = true);
    try {
      final user = await widget.viewModel.repository.resolveQrCode(rawCode);
      if (mounted) {
        Navigator.of(context).pop<ChatUser>(user);
      }
    } catch (err) {
      if (mounted) {
        showSnack(context, err.toString(), isError: true);
        setState(() => _resolving = false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Scan ChatX QR Code')),
      body: Column(
        children: <Widget>[
          Expanded(
            child: Stack(
              fit: StackFit.expand,
              children: <Widget>[
                MobileScanner(
                  controller: _scannerController,
                  onDetect: (capture) {
                    if (_resolving) return;
                    for (final barcode in capture.barcodes) {
                      final val = barcode.rawValue;
                      if (val != null && val.trim().isNotEmpty) {
                        _resolveAndReturn(val);
                        break;
                      }
                    }
                  },
                ),
                if (_resolving)
                  Container(
                    color: Colors.black54,
                    child: const Center(child: CircularProgressIndicator()),
                  ),
              ],
            ),
          ),
          Padding(
            padding: const EdgeInsets.all(16),
            child: Row(
              children: <Widget>[
                Expanded(
                  child: TextField(
                    controller: _manualCtrl,
                    decoration: const InputDecoration(
                      labelText: 'Or paste QR link / token / username@chatx',
                    ),
                  ),
                ),
                const SizedBox(width: 8),
                FilledButton(
                  onPressed: _resolving ? null : () => _resolveAndReturn(_manualCtrl.text),
                  child: const Text('Open'),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
