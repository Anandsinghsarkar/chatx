const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('chatxDesktop', {
  platform: process.platform,
  isDesktop: true,
  packaged: !process.env.CHATX_DESKTOP_URL,
  defaultServerUrl: process.env.CHATX_SERVER_URL || 'https://chatx-api.cyberkingapi.workers.dev',
});
