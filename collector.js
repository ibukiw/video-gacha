// 動画のプールを集める処理(YouTube Data API を呼ぶのはここだけ)。update.js から使う。依存パッケージなし
//
// しくみ:
//   YouTube Data API の検索は1回100ユニット(1日の上限は通常10,000)と高価なので、
//   1日1回(GitHub Actions)まとめて動画を集めて「プール」に貯める。ガチャはブラウザがプールから引く。
//   プールは public/data/pool-ja.json(日本語版)・pool-en.json(English版)で、そのまま公開される。
//   YouTube API の規約(データは30日以内に取り直すか消す)を守るため、取得から20日を過ぎた動画は取り直す。

const fs = require('fs');
const path = require('path');

const KEY = process.env.YOUTUBE_API_KEY;
// APIの1日の上限(ユニット)。YouTube Data API の初期値は 10,000。上限を引き上げてもらった場合は DAILY_QUOTA で変える。
// 上限のぎりぎりまで検索で使い、取り直し・急上昇の取り込み・登録者数の確認など安い呼び出しのために QUOTA_RESERVE だけ残す
const DAILY_QUOTA = Number(process.env.DAILY_QUOTA) || 10000;
const QUOTA_RESERVE = 400;
const SEARCH_COST = 100; // 検索は1回100ユニット。ほかの呼び出し(動画・チャンネルの情報、急上昇)は1回1ユニット
const POOL_MAX = 60000;
const REFRESH_AGE = 20 * 86400e3; // 取得からこれだけ経った動画は取り直す(規約の30日より余裕をもって)
const CHANNEL_TTL = 7 * 86400e3;  // チャンネル登録者数を使い回す期間
const CHANNEL_KEEP = 30 * 86400e3; // これより古いチャンネルの記録は消す(規約の30日)

const API = 'https://www.googleapis.com/youtube/v3';
const START = Date.parse('2007-01-01T00:00:00Z');
const DATA_DIR = path.join(__dirname, 'data');                 // 補充の記録・登録者数のキャッシュ(公開しない)
const PUBLIC_DATA_DIR = path.join(__dirname, 'public', 'data'); // プール(公開する)
const CHANNELS_FILE = path.join(DATA_DIR, 'channels.json');
const STATE_FILE = path.join(DATA_DIR, 'refill-state.json');
const MIN_SUBSCRIBERS = Number(process.env.MIN_SUBSCRIBERS) || 10000; // 投稿者のチャンネル登録者数がこれ未満の動画は除く

// ===== 仕様.xlsx「レア度と排出率」 =====
const RARITIES = [ // 高い順
  { id: 'LR', min: 10000000 }, { id: 'UR', min: 5000000 }, { id: 'SSR', min: 1000000 },
  { id: 'SR', min: 500000 }, { id: 'R', min: 100000 }, { id: 'N', min: 0 },
];
const ORDER = ['N', 'R', 'SR', 'SSR', 'UR', 'LR']; // 低い順
const rarityOf = (views) => RARITIES.find((r) => views >= r.min).id;

// 補充の目安: 1パックあたり、各レア度をこの本数まで集めたい
const TARGET_PER_PACK = { N: 300, R: 160, SR: 80, SSR: 50, UR: 20, LR: 10 };
// 再生数順で検索するときの期間(日)。高いレア度ほど長い期間から探す
const VIEW_WINDOW_DAYS = { R: 7, SR: 30, SSR: 120, UR: 365, LR: 730 };

// ===== パック(ガチャで選べるジャンル) =====
// 振り分けの判定(タイトルのキーワード・Vtuber・YouTubeのカテゴリー)は classify.js にまとめてある
const { PACKS, isVtuber, packOf } = require('./classify');
const VTUBER_WORDS = ['Vtuber', 'ホロライブ', 'にじさんじ', '歌枠', 'Vtuber 切り抜き', '新人Vtuber'];

// YouTubeの動画カテゴリー(日本で使われているもの)。補充の検索に使う
const CATEGORIES = [
  { id: '10', name: '音楽' }, { id: '20', name: 'ゲーム' }, { id: '1', name: '映画とアニメ' }, { id: '24', name: 'エンタメ' },
  { id: '23', name: 'コメディー' }, { id: '22', name: 'ブログ' }, { id: '15', name: 'ペットと動物' }, { id: '17', name: 'スポーツ' },
  { id: '19', name: '旅行とイベント' }, { id: '2', name: '自動車と乗り物' }, { id: '26', name: 'ハウツーとスタイル' },
  { id: '27', name: '教育' }, { id: '28', name: '科学と技術' }, { id: '25', name: 'ニュースと政治' },
];

// 検索語(日本語の動画が引っかかりやすい一般的な語からランダムに選ぶ)
const WORDS = ['やってみた', 'してみた', '実況', '日常', '公式', 'まとめ', '初めて', '今日', '日本', '東京', '大阪', 'おすすめ',
  '紹介', '解説', '歌ってみた', '料理', '猫', '犬', 'ライブ', '切り抜き', '番組', '練習', '比較', 'チャレンジ', '旅行',
  'レビュー', '簡単', '弾いてみた', '踊ってみた', '作ってみた', '思い出', '最新', '昔', '面白い', '散歩', '家族',
  'MV', '公式MV', 'アニメ', '予告', 'ドッキリ', '検証', 'ハイライト', '神回', '名場面', '新曲'];

// 日本語の動画か: タイトルか説明にかなが含まれる、または言語設定が日本語
const KANA = /[぀-ヿ]/;
function isJapanese(s) {
  const lang = s.defaultAudioLanguage || s.defaultLanguage || '';
  return lang.startsWith('ja') || KANA.test(s.title) || KANA.test(s.description || '');
}

// ===== English版: 英語圏の英語の動画 =====
const WORDS_EN = ['vlog', 'official', 'highlights', 'review', 'tutorial', 'reaction', 'challenge', 'prank', 'music video', 'cover',
  'live', 'trailer', 'funny', 'best', 'first time', 'day in the life', 'recipe', 'cat', 'dog', 'travel', 'unboxing', 'explained',
  'news', 'interview', 'behind the scenes', 'comedy', 'gameplay', 'compilation', 'tips', 'diy', 'workout', 'podcast', 'episode',
  'documentary', 'top 10', 'vs', 'short film', 'street food', 'car', 'science', 'history', 'minecraft', 'song', 'acoustic', 'dance'];
const VTUBER_WORDS_EN = ['vtuber', 'hololive english', 'nijisanji en', 'vtuber clips', 'vshojo', 'indie vtuber'];
// 英語以外の文字(かな・漢字・ハングル・キリル・アラビア・デーヴァナーガリー・タイ文字)
const NON_EN = /[぀-ヿ㐀-鿿가-힯Ѐ-ӿ؀-ۿऀ-ॿ฀-๿]/;
// 言語の指定がない動画は、タイトルに英語のよく使う語があるかで見分ける(スペイン語などのラテン文字の動画を除くため)
const EN_WORD = /\b(the|and|of|to|in|for|with|my|i|you|your|is|on|how|what|this|it|we|official|video|vs|live|new|best|music|ft|feat|episode|part|full|first|day|top|why|when|from|at|by|all|get|got|can|will)\b/i;
function isEnglish(s) {
  const lang = (s.defaultAudioLanguage || s.defaultLanguage || '').toLowerCase();
  if (lang && !lang.startsWith('en')) return false;
  if (NON_EN.test(s.title) || NON_EN.test(s.channelTitle || '')) return false;
  return lang.startsWith('en') || EN_WORD.test(s.title);
}

// ===== 地域ごとのプール =====
// ja: 日本語版(日本の動画)、en: English版(英語圏の英語の動画)。プールのファイルも補充の検索も別々。
// APIの使用量とチャンネル登録者数のキャッシュは共通。oldFile は前の版(サーバー版)のプールの置き場所
const REGIONS = {
  ja: { id: 'ja', file: path.join(PUBLIC_DATA_DIR, 'pool-ja.json'), oldFile: path.join(DATA_DIR, 'pool.json'),
        isTarget: isJapanese, words: WORDS, vtWords: VTUBER_WORDS, lang: 'ja', regionCodes: ['JP'], pool: [], byId: new Map(), dirty: false },
  en: { id: 'en', file: path.join(PUBLIC_DATA_DIR, 'pool-en.json'), oldFile: path.join(DATA_DIR, 'pool-en.json'),
        isTarget: isEnglish, words: WORDS_EN, vtWords: VTUBER_WORDS_EN, lang: 'en', regionCodes: ['US', 'GB', 'CA', 'AU'], pool: [], byId: new Map(), dirty: false },
};
const REGION_LIST = Object.values(REGIONS);
// 補充の記録(検索期間・増えなかった組み合わせ)のキー。日本語版は前の版と同じキーのまま
const rkey = (R, k) => (R.id === 'ja' ? k : `${R.id}:${k}`);

for (const R of REGION_LIST) {
  let saved = null;
  for (const f of [R.file, R.oldFile]) {
    try { saved = JSON.parse(fs.readFileSync(f, 'utf8')); break; } catch { /* 無ければ次へ */ }
  }
  for (const v of saved || []) {
    // 古い版で集めた日本語判定のない動画は、タイトルにかなが無ければ捨てる
    if (!v.categoryId || (R.id === 'ja' && !v.ja && !KANA.test(v.title))) continue;
    v.rarity = rarityOf(v.views); // レア度の基準が変わっても再計算する
    if (R.id === 'ja') v.ja = true;
    if (v.vtuber !== undefined) v.vtuber = isVtuber({ channelTitle: v.channel, title: v.title });
    v.pack = packOf(v.categoryId, v.vtuber, v.title);
    if (!v.pack) continue;
    R.pool.push(v);
    R.byId.set(v.id, v);
  }
  if (saved && !fs.existsSync(R.file)) R.dirty = true; // 前の版のファイルから移したときは、新しい場所に書き出す
}

function savePool(R) {
  if (!R.dirty) return;
  fs.mkdirSync(PUBLIC_DATA_DIR, { recursive: true });
  const tmp = R.file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(R.pool));
  fs.renameSync(tmp, R.file);
  R.dirty = false;
}

function countBy(R, pack) {
  const c = Object.fromEntries(ORDER.map((r) => [r, 0]));
  for (const v of R.pool) if (!pack || v.pack === pack) c[v.rarity]++;
  return c;
}

function durationSec(iso) {
  const m = /P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/.exec(iso || '');
  if (!m) return null;
  return (+(m[1] || 0)) * 86400 + (+(m[2] || 0)) * 3600 + (+(m[3] || 0)) * 60 + (+(m[4] || 0));
}

function toCard(v) {
  const s = v.snippet;
  const views = Number(v.statistics.viewCount);
  const vtuber = isVtuber(s);
  return {
    id: v.id,
    title: s.title,
    channel: s.channelTitle,
    channelId: s.channelId,
    categoryId: s.categoryId,
    vtuber,
    pack: packOf(s.categoryId, vtuber, s.title),
    publishedAt: s.publishedAt,
    thumbnail: (s.thumbnails.high || s.thumbnails.medium || s.thumbnails.default).url,
    views,
    likes: v.statistics.likeCount === undefined ? null : Number(v.statistics.likeCount),
    comments: v.statistics.commentCount === undefined ? null : Number(v.statistics.commentCount),
    duration: durationSec(v.contentDetails.duration),
    rarity: rarityOf(views),
    fetchedAt: Date.now(), // 取得した時刻(20日を過ぎたら取り直す)
  };
}

// ===== チャンネル登録者数 =====
// 動画の情報には登録者数が無いので、チャンネルの情報を別に取る(50チャンネルで1ユニット)。
// 何度も問い合わせないよう data/channels.json に保存し、7日間使い回す。30日を過ぎた記録は消す
const channels = new Map(); // channelId -> { subs: 数 or null(非公開), at: 取得時刻 }
let channelsDirty = false;
try {
  for (const [id, c] of Object.entries(JSON.parse(fs.readFileSync(CHANNELS_FILE, 'utf8')))) {
    if (Date.now() - (c.at || 0) < CHANNEL_KEEP) channels.set(id, c); else channelsDirty = true;
  }
} catch { /* 初回はファイルなし */ }
function saveChannels() {
  if (!channelsDirty) return;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(CHANNELS_FILE, JSON.stringify(Object.fromEntries(channels)));
  channelsDirty = false;
}

async function ensureChannels(ids) {
  const need = [...new Set(ids)].filter((id) => id && !(Date.now() - (channels.get(id)?.at || 0) < CHANNEL_TTL));
  for (let i = 0; i < need.length; i += 50) {
    const batch = need.slice(i, i + 50);
    const body = await api('channels', { part: 'statistics', id: batch.join(','), maxResults: '50' });
    const found = new Map((body.items || []).map((c) => [c.id, c.statistics]));
    for (const id of batch) {
      const st = found.get(id);
      // 登録者数を非公開にしているチャンネルは確認できないので null(=対象外)
      const subs = st && !st.hiddenSubscriberCount && st.subscriberCount !== undefined ? Number(st.subscriberCount) : null;
      channels.set(id, { subs, at: Date.now() });
    }
    channelsDirty = true;
  }
}
const subsOf = (channelId) => channels.get(channelId)?.subs ?? null;

function removeFromPool(R, id) {
  if (!R.byId.has(id)) return;
  R.byId.delete(id);
  R.pool = R.pool.filter((v) => v.id !== id);
  R.dirty = true;
}

// 取得した動画を地域 R のプールに追加し、追加できたレア度の内訳を返す。
// その地域の対象でない動画(日本語版なら日本語以外、English版なら英語以外)は入れない。
// 投稿者のチャンネル登録者数が MIN_SUBSCRIBERS 未満の動画も入れない(既にあれば取り除く)
async function addVideos(R, items) {
  const added = Object.fromEntries(ORDER.map((r) => [r, 0]));
  const cards = [];
  for (const v of items || []) {
    const s = v.snippet;
    if (!s || s.liveBroadcastContent !== 'none' || v.statistics?.viewCount === undefined || !R.isTarget(s)) continue;
    const card = toCard(v);
    if (!card.pack) continue; // どのパックにも入らないカテゴリー(非営利団体など)は除く
    if (R.id === 'ja') card.ja = true;
    cards.push(card);
  }
  await ensureChannels(cards.map((c) => c.channelId));
  for (const card of cards) {
    card.subs = subsOf(card.channelId);
    if (card.subs === null || card.subs < MIN_SUBSCRIBERS) { removeFromPool(R, card.id); continue; }
    R.dirty = true;
    const old = R.byId.get(card.id);
    if (old) { Object.assign(old, card); continue; } // 既にあれば再生数などを更新
    R.pool.push(card);
    R.byId.set(card.id, card);
    added[card.rarity]++;
  }
  if (R.pool.length > POOL_MAX) {
    // あふれたらNから間引く
    let extra = R.pool.length - POOL_MAX;
    R.pool = R.pool.filter((v) => (extra > 0 && v.rarity === 'N' ? (extra--, R.byId.delete(v.id), false) : true));
  }
  return added;
}

// ===== YouTube API =====
// 補充の記録(本日の使用量・増えなかった組み合わせ・検索期間)は、次の実行に引き継ぐためファイルに保存する
const MISS_TTL = 7 * 86400e3; // 「増えなかった」記録は7日で忘れる(そのうち新しい動画が出るため)
let usage = { day: '', searches: 0, units: 0 };
const dateWindows = new Map(); // 投稿日順の検索期間(時間)。取れる本数で伸び縮み
const misses = new Map(); // "pack:rarity" → { n: 連続で増えなかった回数, at: 最後に記録した時刻 }
try {
  const s = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  if (s.usage) usage = { day: String(s.usage.day || ''), searches: Number(s.usage.searches) || 0,
    units: Number(s.usage.units ?? (Number(s.usage.searches) || 0) * (SEARCH_COST + 1)) || 0 };
  for (const [k, v] of Object.entries(s.dateWindows || {})) dateWindows.set(k, Number(v));
  for (const [k, v] of Object.entries(s.misses || {})) {
    if (v && Date.now() - v.at < MISS_TTL) misses.set(k, { n: Number(v.n) || 0, at: v.at });
  }
} catch (e) {
  if (e.code !== 'ENOENT') console.error('補充の記録を読めませんでした:', e.message);
}
function saveState() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = STATE_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ usage, dateWindows: Object.fromEntries(dateWindows), misses: Object.fromEntries(misses) }, null, 1));
  fs.renameSync(tmp, STATE_FILE);
}
function missCount(key) {
  const m = misses.get(key);
  return m && Date.now() - m.at < MISS_TTL ? m.n : 0;
}

// APIの1日の上限は、太平洋時間の0時にリセットされる。日付もそれに合わせて数える
const quotaDay = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date());
function rollDay() {
  const today = quotaDay();
  if (usage.day !== today) usage = { day: today, searches: 0, units: 0 };
}
// 検索1回分(検索100 + 見つかった動画の情報1 + チャンネルの登録者数1)を使っても、予備が残るか
function canSearch() {
  rollDay();
  return usage.units + SEARCH_COST + 2 <= DAILY_QUOTA - QUOTA_RESERVE;
}
const quotaText = () => `本日 ${usage.units.toLocaleString()}/${DAILY_QUOTA.toLocaleString()}ユニット・検索${usage.searches}回`;

const KEY_ERROR_REASONS = ['keyInvalid', 'keyExpired', 'accessNotConfigured', 'forbidden', 'ipRefererBlocked'];
let keyError = null;

async function api(endpoint, params) {
  if (!KEY) throw new Error('YOUTUBE_API_KEY が設定されていません');
  rollDay();
  if (usage.units >= DAILY_QUOTA) throw new Error('本日のAPIの上限に達しています');
  usage.units += endpoint === 'search' ? SEARCH_COST : 1;
  saveState();
  const qs = new URLSearchParams({ key: KEY, ...params });
  const res = await fetch(`${API}/${endpoint}?${qs}`);
  const body = await res.json();
  if (!res.ok) {
    // 上限に達したと言われたら、数え間違いがあっても今日はもう呼ばない
    if (body.error?.errors?.some((e) => e.reason === 'quotaExceeded' || e.reason === 'dailyLimitExceeded')) {
      usage.units = DAILY_QUOTA;
      saveState();
      console.log('APIの1日の上限に達しました');
    }
    const msg = body.error?.message || `API ${res.status}`;
    // キーそのものが使えないときは記録して、update.js が失敗として終われるようにする
    if (body.error?.errors?.some((e) => KEY_ERROR_REASONS.includes(e.reason)) || /API key/i.test(msg)) keyError = msg;
    throw new Error(msg);
  }
  return body;
}

const summary = (added) => ORDER.filter((r) => added[r]).map((r) => `${r}+${added[r]}`).join(' ') || '+0';
const packName = (pack) => (pack ? PACKS.find((p) => p.id === pack).name : '全体');
const pick = (list) => list[Math.floor(Math.random() * list.length)];

// 検索して補充する。rarity が N なら投稿日順(ふつうの動画)、それ以外は再生数順(人気の動画)で探す
// pack を指定すると、そのパックに含まれるYouTubeカテゴリーから1つ選んで検索する
async function refill(R, pack, rarity = 'N') {
  if (!canSearch()) return null;
  // エンタメは、ときどきVtuberの語で検索する(Vtuberはカテゴリーで絞れないため)
  const vtuberSearch = pack === 'ent' && Math.random() < 0.35;
  const cats = pack ? PACKS.find((p) => p.id === pack).cats : [];
  const cat = vtuberSearch || !cats.length ? '' : cats[Math.floor(Math.random() * cats.length)];
  const byViews = rarity !== 'N';
  const winKey = rkey(R, cat || 'all');
  const hours = byViews ? VIEW_WINDOW_DAYS[rarity] * 24 : dateWindows.get(winKey) || (cat ? 24 * 30 : 24 * 3);
  const from = START + Math.random() * (Date.now() - START - hours * 3600e3 - 86400e3);
  const params = {
    part: 'id', type: 'video', maxResults: '50',
    order: byViews ? 'viewCount' : 'date',
    q: pick(vtuberSearch ? R.vtWords : R.words),
    regionCode: pick(R.regionCodes), relevanceLanguage: R.lang,
    publishedAfter: new Date(from).toISOString(),
    publishedBefore: new Date(from + hours * 3600e3).toISOString(),
  };
  if (cat) params.videoCategoryId = cat;

  usage.searches++;
  saveState();
  const found = await api('search', params);
  const ids = (found.items || []).map((i) => i.id.videoId).filter(Boolean);
  let added = Object.fromEntries(ORDER.map((r) => [r, 0]));
  if (ids.length) {
    const detail = await api('videos', { part: 'snippet,statistics,contentDetails', id: ids.join(',') });
    added = await addVideos(R, detail.items);
  }
  if (!byViews) {
    const n = ORDER.reduce((a, r) => a + added[r], 0);
    const next = n < 10 ? hours * 2 : n >= 40 ? hours / 2 : hours;
    dateWindows.set(winKey, Math.min(Math.max(next, 1), 24 * 365));
    saveState();
  }
  const via = vtuberSearch ? 'Vtuber検索' : cat ? CATEGORIES.find((c) => c.id === cat).name : '全カテゴリー';
  console.log(`補充[${R.id}/${params.regionCode} ${packName(pack)}(${via})/${rarity}狙い]: ${summary(added)}(合計 ${R.pool.length}本 / ${quotaText()})`);
  return added;
}

// 取得から REFRESH_AGE を過ぎた動画(取得時刻のない前の版の動画も)を取り直す(50本で1ユニットと安い)。
// 再生数などを新しくし、登録者数が足りなくなった・削除・非公開・対象外になった動画はプールから取り除く
async function refreshStale(R) {
  const stale = R.pool.filter((v) => !(Date.now() - (v.fetchedAt || 0) < REFRESH_AGE)).map((v) => v.id);
  if (!stale.length) return;
  const before = R.pool.length;
  let checked = 0;
  for (let i = 0; i < stale.length; i += 50) {
    const ids = stale.slice(i, i + 50);
    try {
      const body = await api('videos', { part: 'snippet,statistics,contentDetails', id: ids.join(',') });
      await addVideos(R, body.items);
    } catch (e) { console.error(`取り直しエラー[${R.id}]:`, e.message); break; } // APIが使えないときは、残りは次回に回す
    checked += ids.length;
    // 取り直せなかった動画(削除・非公開・対象外など)は、古いデータを残さないよう取り除く
    for (const id of ids) { const v = R.byId.get(id); if (v && !(Date.now() - (v.fetchedAt || 0) < REFRESH_AGE)) removeFromPool(R, id); }
  }
  console.log(`取り直し[${R.id}]: ${checked}/${stale.length}本を確認 → ${before - R.pool.length}本を除外。残り ${R.pool.length}本`);
}

// 急上昇動画をカテゴリーごとに取り込む(1ページ1ユニットと安い)。高レア度の動画を集めやすい。
// English版は US・GB・CA・AU の急上昇から、英語の動画だけを取り込む
async function importPopular(R) {
  const total = Object.fromEntries(ORDER.map((r) => [r, 0]));
  for (const regionCode of R.regionCodes) {
    for (const cat of [null, ...CATEGORIES.map((c) => c.id)]) {
      let pageToken = '';
      for (let page = 0; page < (cat ? 1 : 4); page++) {
        try {
          const params = { part: 'snippet,statistics,contentDetails', chart: 'mostPopular', regionCode, maxResults: '50' };
          if (cat) params.videoCategoryId = cat;
          if (pageToken) params.pageToken = pageToken;
          const body = await api('videos', params);
          const added = await addVideos(R, body.items);
          ORDER.forEach((r) => (total[r] += added[r]));
          pageToken = body.nextPageToken;
          if (!pageToken) break;
        } catch { break; } // 急上昇が用意されていないカテゴリーもある
      }
    }
  }
  console.log(`急上昇の取り込み[${R.id}]: ${summary(total)}(合計 ${R.pool.length}本)`);
}

// 補充する「地域×パック×レア度」を選ぶ。目安(TARGET_PER_PACK)に対して一番少ない組み合わせから。
// 目安に届いた後も止めずに、目安の比率を保ったまま増やし続ける(APIの上限まで補充するため)。
// 日本語版とEnglish版をまとめて比べるので、少ない方から先に補充される。何度探しても増えない組み合わせは後回し
function neediestBucket() {
  let best = null;
  for (const R of REGION_LIST) {
    for (const p of PACKS) {
      const counts = countBy(R, p.id);
      for (const r of ORDER) {
        const fill = counts[r] / TARGET_PER_PACK[r];
        const score = 1 / ((1 + fill) * (1 + 2 * missCount(rkey(R, `${p.id}:${r}`))));
        if (!best || score > best.score) best = { R, pack: p.id, rarity: r, score };
      }
    }
  }
  return best;
}

// 一番足りない組み合わせを1回検索する。検索できなかったら null
async function refillNeediest() {
  const b = neediestBucket();
  if (!b) return null;
  const added = await refill(b.R, b.pack, b.rarity);
  if (!added) return null;
  const key = rkey(b.R, `${b.pack}:${b.rarity}`);
  misses.set(key, { n: added[b.rarity] ? 0 : missCount(key) + 1, at: Date.now() });
  saveState();
  return added;
}

function saveAll() {
  for (const R of REGION_LIST) savePool(R);
  saveChannels();
  saveState();
}

module.exports = { REGIONS, REGION_LIST, refreshStale, importPopular, refillNeediest, canSearch, saveAll, quotaText, hasKey: () => !!KEY, get keyError() { return keyError; } };
