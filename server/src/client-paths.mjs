// Shared by the edge and the HTTP server. Only published game files are routable.
export function clientFile(path) {
  if (['/', '/teams/', '/1vw/'].includes(path)) return path.slice(1) + 'index.html';
  if (/^\/(?:teams\/|1vw\/)?index\.html$/.test(path) || path === '/style.css' ||
      /^\/src\/(?:gauntlet\/|teams\/|transport\/)?(?!firebase-)[a-zA-Z0-9-]+\.js$/.test(path)) {
    return path.slice(1);
  }
  return null;
}
