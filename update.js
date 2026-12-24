// 動画のプールを更新して終わるスクリプト。GitHub Actions が1日1回動かす(手元でも動かせる)
//   node --env-file=.env update.js                    … APIの1日の上限まで更新する
//   node --env-file=.env update.js --max-searches 2   … 検索を2回までにする(確認用)
// 順番: 古くなった動画の取り直し(規約の30日対策) → 急上昇の取り込み → 検索での補充 → 保存

const C = require('./collector');

const arg = (name) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : undefined; };
const MAX_SEARCHES = arg('--max-searches') !== undefined ? Number(arg('--max-searches')) : Infinity;
const TIME_LIMIT = (Number(arg('--minutes')) || 40) * 60e3; // GitHub Actions を長く動かし続けないための上限

if (!C.hasKey()) {
  console.error('YOUTUBE_API_KEY が設定されていません。.env.example を参考に .env を作るか、GitHub の Secrets に登録してください。');
  process.exit(1);
}

(async () => {
  const started = Date.now();
  const sizes = () => C.REGION_LIST.map((R) => `${R.id} ${R.pool.length}本`).join(' / ');
  console.log(`更新を始めます(${sizes()})`);

  for (const R of C.REGION_LIST) await C.refreshStale(R);
  C.saveAll();

  for (const R of C.REGION_LIST) await C.importPopular(R).catch((e) => console.error(`急上昇エラー[${R.id}]:`, e.message));
  C.saveAll();

  let n = 0;
  while (n < MAX_SEARCHES && C.canSearch() && Date.now() - started < TIME_LIMIT) {
    try {
      if (!(await C.refillNeediest())) break;
    } catch (e) { console.error('補充エラー:', e.message); break; }
    if (++n % 5 === 0) C.saveAll();
  }
  C.saveAll();
  console.log(`更新が終わりました(${sizes()} / 検索${n}回 / ${C.quotaText()} / ${Math.round((Date.now() - started) / 1000)}秒)`);
  if (C.keyError) {
    console.error(`APIキーが使えません: ${C.keyError}`);
    console.error('GitHub の Settings → Secrets and variables → Actions で YOUTUBE_API_KEY を確かめてください。');
    process.exit(1);
  }
})().catch((e) => { console.error(e); C.saveAll(); process.exit(1); });
