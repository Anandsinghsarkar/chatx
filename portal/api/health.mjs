export default {
  async fetch() {
    return Response.json(
      {
        ok: true,
        app: 'ChatX',
        mode: 'website-and-app-download',
        version: '1.0.0',
        androidSupport: 'Android 9 (API 28) to Android 16 (API 36)',
        apkDownloadPath: '/downloads/ChatX-Android.apk',
        apkReady: Boolean(process.env.HF_TOKEN),
        timestamp: Date.now(),
      },
      { status: 200, headers: { 'Cache-Control': 'no-store' } },
    );
  },
};
