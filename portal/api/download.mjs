const DEFAULT_REPO_ID = 'CyberNothing/Chatx';
const APK_OBJECT_PATH = 'chatx_releases/ChatX-Android-v2.0.0.apk';
const GITHUB_APK_URL = 'https://github.com/Anandsinghsarkar/chatx/raw/main/frontend/public/downloads/ChatX-Android.apk';

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const meta = {
      appName: 'ChatX',
      version: '2.0.0',
      packageId: 'com.anand.chatx',
      minAndroid: 'Android 8.0 (API 26)',
      maxAndroid: 'Android 16 (API 36)',
      fileName: 'ChatX-Android-v2.0.0.apk',
      sizeBytes: 72440677,
      downloadUrl: '/downloads/ChatX-Android.apk',
      directApkUrl: GITHUB_APK_URL,
      ready: true,
    };

    if (request.method === 'HEAD') {
      return new Response(null, {
        status: 200,
        headers: {
          'Content-Type': 'application/vnd.android.package-archive',
          'Content-Disposition': 'attachment; filename="ChatX-Android-v2.0.0.apk"',
          'Content-Length': String(meta.sizeBytes),
          'Cache-Control': 'public, max-age=300',
        },
      });
    }

    if (url.searchParams.get('info') === '1') {
      return Response.json(meta, {
        status: 200,
        headers: { 'Cache-Control': 'no-store' },
      });
    }

    const token = process.env.HF_TOKEN || '';
    const repoId = process.env.HF_REPO_ID || DEFAULT_REPO_ID;
    const repoType = process.env.HF_REPO_TYPE || 'dataset';
    if (!token) {
      return new Response(null, {
        status: 302,
        headers: {
          Location: GITHUB_APK_URL,
          'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer',
        },
      });
    }

    const plural = repoType === 'model' ? 'models' : `${repoType}s`;
    const base =
      repoType === 'model'
        ? `https://huggingface.co/${repoId}/resolve/main`
        : `https://huggingface.co/${plural}/${repoId}/resolve/main`;
    const encodedPath = APK_OBJECT_PATH.split('/').map(encodeURIComponent).join('/');
    const targetUrl = `${base}/${encodedPath}`;

    // Handle redirect manually so HF_TOKEN is sent only to huggingface.co, never to S3 pre-signed URLs
    const probe = await fetch(targetUrl, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
      redirect: 'manual',
    });

    let upstream = probe;
    if (probe.status >= 300 && probe.status < 400) {
      const location = probe.headers.get('location');
      if (location) {
        const resolved = new URL(location, targetUrl).toString();
        return new Response(null, {
          status: 302,
          headers: {
            Location: resolved,
            'Cache-Control': 'no-store',
            'Referrer-Policy': 'no-referrer',
          },
        });
      }
    }

    if (!upstream.ok || !upstream.body) {
      return new Response(null, {
        status: 302,
        headers: {
          Location: GITHUB_APK_URL,
          'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer',
        },
      });
    }

    const headers = new Headers({
      'Content-Type': 'application/vnd.android.package-archive',
      'Content-Disposition': 'attachment; filename="ChatX-Android-v2.0.0.apk"',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'public, max-age=3600',
    });
    const len = upstream.headers.get('content-length');
    if (len) headers.set('Content-Length', len);

    return new Response(upstream.body, { status: 200, headers });
  },
};
