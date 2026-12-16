const { app, BrowserWindow, net, protocol, session, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const REMOTE_URL = process.env.CHATX_DESKTOP_URL ? process.env.CHATX_DESKTOP_URL.trim() : '';
const DEFAULT_SERVER_URL = process.env.CHATX_SERVER_URL || 'https://chatx-api.cyberkingapi.workers.dev';
const WWW_ROOT = path.join(__dirname, 'www');
const ICON_PATH = path.join(__dirname, 'icons', 'icon-256.png');

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'chatx',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

let mainWindow = null;

function registerPackagedProtocol() {
  protocol.handle('chatx', (request) => {
    const parsed = new URL(request.url);
    let rel = decodeURIComponent(parsed.pathname || '/').replace(/^\/+/, '');
    if (!rel || rel === '/') rel = 'index.html';

    const candidate = path.resolve(WWW_ROOT, rel);
    const safeTarget = candidate.startsWith(WWW_ROOT + path.sep) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()
      ? candidate
      : path.join(WWW_ROOT, 'index.html');

    return net.fetch(pathToFileURL(safeTarget).toString());
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 380,
    minHeight: 620,
    title: 'ChatX',
    icon: fs.existsSync(ICON_PATH) ? ICON_PATH : undefined,
    backgroundColor: '#FFFFFF',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  // Grant WebRTC camera/microphone/notification permissions cleanly for ChatX origin
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    const allowed = ['media', 'notifications', 'audioCapture', 'videoCapture', 'mediaKeySystem'];
    callback(allowed.includes(permission));
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  if (REMOTE_URL) {
    mainWindow.loadURL(REMOTE_URL);
  } else if (fs.existsSync(path.join(WWW_ROOT, 'index.html'))) {
    mainWindow.loadURL('chatx://app/index.html');
  } else {
    mainWindow.loadURL(DEFAULT_SERVER_URL);
  }
}

app.whenReady().then(() => {
  registerPackagedProtocol();
  createWindow();
});

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
