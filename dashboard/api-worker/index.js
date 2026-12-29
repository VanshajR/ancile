// Private: no public address. Only the dashboard reaches it, and it only reaches the bot through the tunnel.
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    return env.BOT.fetch(`http://127.0.0.1:8790${url.pathname}${url.search}`, request);
  },
};
