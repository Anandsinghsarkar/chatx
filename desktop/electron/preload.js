const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('chatxDesktop', {
  platform: process.platform,
  isDesktop: true,
  packaged: !process.env.CHATX_DESKTOP_URL,
  defaultServerUrl: process.env.CHATX_SERVER_URL || 'http://127.0.0.1:8787',
});
