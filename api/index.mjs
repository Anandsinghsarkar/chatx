import { createChatXHandler } from '../backend/node/server.mjs';

const handlerPromise = createChatXHandler();

export default {
  async fetch(request) {
    const handler = await handlerPromise;
    return handler(request);
  },
};
