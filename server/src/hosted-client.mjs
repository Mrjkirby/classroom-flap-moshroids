// The Pages deployment keeps its original portal. The KNAS build must never
// send a learner to that portal, including after a dropped WebSocket.
export const gameOrigin = 'https://moshroids-staging.mrjkirby.workers.dev';
const oldPortal = 'https://spelling-snake-mr-kirby.mr-kirby.chatgpt.site';

export function hostedSource(file, source) {
  if (file.endsWith('.html')) {
    source = source.replace(/<a class="classroom-launch-link"[^>]*>[^<]*<\/a>/,
      '<p class="knas-launch-help">A verified LLP launch is required. Return to your sign-in window to play.</p>');
  } else if (file === 'src/transport/launch-adapter.js') {
    // A fixed, exact target for opener messages. Never trust a query parameter
    // or a caller-supplied origin. The server must still validate each grant.
    source = source.replace(oldPortal, gameOrigin);
  } else if (file === 'src/transport/knas-player.js') {
    source = source.replace(oldPortal + '/', './')
      .replace('Return to the classroom portal', 'Retry this game');
  }
  if (/chatgpt\.site|github\.io/i.test(source))
    throw new Error('External launch dependency in hosted asset: ' + file);
  return source;
}
