// The Pages deployment keeps its original portal. The KNAS build must never
// send a learner to that portal, including after a dropped WebSocket.
export const gameOrigin = 'https://moshroids-staging.mrjkirby.workers.dev';
const oldPortal = 'https://spelling-snake-mr-kirby.mr-kirby.chatgpt.site';

export function hostedSource(file, source, native = false) {
  if (native && file === 'src/bootstrap.js') return "import './transport/llp-signin.js';";
  if (file.endsWith('.html')) {
    source = source.replace(/<a class="classroom-launch-link"[^>]*>[^<]*<\/a>/,
      '<p class="knas-launch-help">A verified LLP launch is required. Return to your sign-in window to play.</p>');
    if (native) source = source.replace(/<div class="pilot-login-panel">[\s\S]*?<\/section>/,
      '<div class="pilot-login-panel"><div class="wormhole-kicker">LLP MULTIPLAYER</div>' +
      '<h1 id="pilotLoginTitle">MOSHROIDS</h1><div id="llpEntry">Loading sign-in…</div>' +
      '<div class="pilot-login-status" id="pilotLoginStatus" role="status"></div></div></section>');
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
  // The one optional outbound destination is never a bootstrap or login dependency.
  if (native && file.endsWith('.html')) {
    const back = '<a class="llp-back" rel="noreferrer" href="https://llp-student.mrjkirby.workers.dev/#games">Back to LLP Games</a>';
    source = source.replace('<div class="pilot-login-panel">', '$&' + back)
      .replace('<div class="topbar-tools">', '$&' + back);
  }
  return source;
}
