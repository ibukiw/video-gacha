// 手元で確認するための、ファイルを配るだけのサーバー(APIキー不要・依存パッケージなし)
//   node server.js → http://localhost:3000
// 公開版(GitHub Pages)と同じく public/ をそのまま配る。動画のプールは update.js で作った public/data/ のもの。
// 公開版と違うのは、BGM の曲一覧(/api/bgm)を返すことだけ(音源ファイルは公開しないため、公開版は音なし)。
// 確認用の設定: NO_AUDIO=1 で音源を配らない(公開版と同じ音なしの状態)、BASE=/名前 で /名前/ の下に配る

const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 3000;
const NO_AUDIO = !!process.env.NO_AUDIO;
const BASE = (process.env.BASE || '').replace(/\/+$/, '');
const PUBLIC_DIR = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.txt': 'text/plain; charset=utf-8' };

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (BASE && url.pathname === BASE) { res.writeHead(301, { Location: BASE + '/' }); res.end(); return; }
  if (BASE && !url.pathname.startsWith(BASE + '/')) { res.writeHead(404); res.end('Not found'); return; }
  const pathname = url.pathname.slice(BASE.length);

  // BGM: public/audio/opentracks/ に置かれた曲ファイルの一覧(ダウンロードしたままのファイル名で置けるように)
  if (pathname === '/api/bgm' && !NO_AUDIO) { // 音なしのときは公開版と同じく 404
    fs.readdir(path.join(PUBLIC_DIR, 'audio', 'opentracks'), (err, names) => {
      res.writeHead(200, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ files: err ? [] : names.filter((n) => /\.(mp3|ogg|m4a|wav)$/i.test(n)) }));
    });
    return;
  }

  const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
  const file = path.join(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); res.end(); return; }
  if (NO_AUDIO && rel.startsWith('audio/')) { res.writeHead(404); res.end('Not found'); return; }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); res.end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
}).listen(PORT, () => {
  console.log(`動画ガチャ: http://localhost:${PORT}${BASE}/${NO_AUDIO ? '(音なし)' : ''}`);
});
