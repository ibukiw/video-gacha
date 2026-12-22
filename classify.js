// 動画をどのパック(マシン)に入れるかの判定。server.js から使う(依存パッケージなし)
//
// 判定の順番:
//   1. タイトルのキーワード(B案): 歌ってみた・MV などは音楽、ゲームの名前などはゲーム、解説・ニュースなどは学び、
//      教育・ブログなどのカテゴリーのお笑い・切り抜きなどはエンタメ、教育・ゲームなどのカテゴリーのレシピ・Vlogなどは暮らし
//   2. Vtuber: 音楽・ゲーム以外のカテゴリーなら、エンタメ
//   3. 「ブログ」カテゴリーでスポーツの語があれば、エンタメ(C案)
//   4. どれにも当たらなければ、投稿者が選んだYouTubeのカテゴリーで決める
// YouTubeのカテゴリーは投稿者が選ぶもので、チャンネルの全動画を同じカテゴリーにしていることも多いため、
// タイトルからはっきり分かるときはそちらを優先する

const PACKS = [
  { id: 'music', name: '音楽', desc: 'MV・歌ってみた・ライブ', cats: ['10'] },
  { id: 'game', name: 'ゲーム', desc: 'ゲーム実況・ゲーム紹介', cats: ['20'] },
  { id: 'ent', name: 'エンタメ', desc: 'お笑い・Vtuber・アニメ・スポーツ', cats: ['23', '24', '1', '17'] },
  { id: 'life', name: '暮らし', desc: 'Vlog・動物・旅・料理・美容・乗り物', cats: ['22', '15', '19', '26', '2'] },
  { id: 'learn', name: '学び', desc: '解説・ニュース・科学', cats: ['27', '28', '25'] },
];
const CATEGORY_TO_PACK = Object.fromEntries(PACKS.flatMap((p) => p.cats.map((c) => [c, p.id])));
const MUSIC_CAT = '10', GAME_CAT = '20', BLOG_CAT = '22', SPORTS_CAT = '17';

// Vtuberの判定: チャンネル名・タイトル・タグに関連語があるか。
// 説明文は使わない(Vtuberではない動画でも、説明文で名前やハッシュタグに触れているだけで引っかかるため)
const VTUBER = /vtuber|v tuber|ブイチューバー|バーチャルyoutuber|バーチャルライバー|ホロライブ|hololive|にじさんじ|nijisanji|ぶいすぽ|vspo|ななしいんく|774inc|のりプロ|あおぎり高校|ネオポルテ|holostars|ホロスターズ|vshojo|phase connect|idol corp/i;
function isVtuber(s) {
  return VTUBER.test([s.channelTitle, s.title, (s.tags || []).join(' ')].join('\n'));
}

// ----- B案: タイトルのキーワード -----
// 音楽: 歌・演奏・MV。どのカテゴリーの動画でも音楽にする(ゲーム実況者の歌ってみた、など)
const MUSIC_WORDS = /歌ってみた|歌って(?:弾いて|踊って)みた|弾いてみた|叩いてみた|吹いてみた|演奏してみた|踊ってみた|弾き語り|歌枠|オリジナル曲|\bM\/?V\b|music video|official audio|lyric video|リリックビデオ|covered by|acoustic cover|dance practice|ダンスプラクティス|performance (?:video|clip)|[(（【\[]\s*(?:self\s*)?cover\s*[)）】\]]/i;
// ゲーム: ゲームの名前・ゲーム実況。「ゲーム」「実況」だけでは決めない(「ペットボトル当てゲーム」「スポーツ実況」などがあるため)
// 「モンスト」は「デモンストレーション」に含まれるので、後ろに「レ」が続くときは除く
const GAME_WORDS = /ゲーム実況|実況プレイ|プレイ動画|マイクラ|マインクラフト|minecraft|スプラトゥーン|スプラ3|ポケモン|pokemon|\bapex\b|フォートナイト|fortnite|原神|崩壊スターレイル|崩壊3rd|スターレイル|モンスト(?!レ)|パズドラ|スト6|ストリートファイター|valorant|ヴァロラント|あつ森|あつまれどうぶつの森|ドラクエ|ドラゴンクエスト|ファイナルファンタジー|\bff\d|スマブラ|マリオ|ゼルダ|\bgta\b|7dtd|プロセカ|ブロスタ|荒野行動|ウマ娘|among\s?us|elden\s?ring|エルデンリング|バイオハザード|モンハン|モンスターハンター|ブルアカ|学マス|デッドバイデイライト|\bdbd\b|オーバーウォッチ|overwatch|league of legends|リーグ・?オブ・?レジェンド|ガンダムブレイカー|キングダムハーツ|kingdom hearts|ホラーゲーム|ゆっくり実況|バカゲー|クソゲー|efootball|プロスピ|ザ・シムズ|the sims|steam|nintendo switch|switch2|\bps5\b/i;
// 学び: 解説・ニュースなど。ゲーム・音楽・スポーツのカテゴリーの動画には使わない
// (攻略解説や楽曲解説はゲーム・音楽のまま。スポーツは「試合の解説者」の話が多いため)
const LEARN_WORDS = /解説|ニュース|速報|講座|授業|入門|勉強法|わかりやすく|分かりやすく/i;
// エンタメ: お笑い・切り抜き・ドッキリなど。教育・科学技術・ブログ・ハウツーのカテゴリーの動画に使う
// (解説・ニュースの語が先に当たれば学びのまま)。「コント」は「コントローラー」を除く
const ENT_WORDS = /切り抜き|ドッキリ|コント(?!ロ)|漫才|お笑い|芸人|モニタリング|あるある|2ch|２ch|2ちゃん/i;
// ニュースのカテゴリーは政治の切り抜きが多いので、お笑いがはっきり分かる語だけ
const ENT_STRONG = /ドッキリ|コント(?!ロ)|漫才|お笑い|芸人/i;
const ENT_CATS = new Set(['27', '28', '22', '26']), NEWS_CAT = '25';
// 暮らし: レシピ・Vlogなど。教育・科学技術・ニュース・ゲームのカテゴリーの動画に使う
// (「料理」だけでは決めない。「料理と心の関係」のような解説があるため)
const LIFE_WORDS = /レシピ|\bvlog\b|ライフハック|暮らしの知恵|ルームツアー/i;
const LIFE_FROM = new Set(['27', '28', '25', '20']);

// ----- C案: 「ブログ」カテゴリーのスポーツ -----
const SPORTS_WORDS = /サッカー|野球|プロ野球|甲子園|バスケ|バレーボール|バレー日本代表|テニス|ゴルフ|ボクシング|格闘技|\bufc\b|rizin|ブレイキングダウン|breaking ?down|\bnba\b|\bmlb\b|\bwbc\b|\bnfl\b|jリーグ|プレミアリーグ|ワールドカップ|w杯|大谷翔平|ロナウド|メッシ|ネイマール|ジョーダン|レブロン|オリンピック|五輪|陸上|マラソン|駅伝|フィギュアスケート|相撲|大相撲|ラグビー|卓球|競泳|\bf1\b|ホームラン|ゴール(?!デン)|ドリブル|ダンク|スポーツ/i;

// ----- English版(英語の動画)のキーワード -----
// 上の日本語のキーワードには英語のタイトルはほぼ当たらないので、同じ順番の判定に英語の語を足す
const EN_WORDS = {
  music: /\bofficial (?:music |lyric )?video\b|\blyrics?\b|\blive performance\b|\bacoustic\b|\b(?:piano|guitar) cover\b|\bkaraoke\b|\bremix\b|\bfeat\./i, // 「ft.」はコラボ動画にも使われるので入れない
  game: /\bgameplay\b|\blet'?s play\b|\bwalkthrough\b|\bplaythrough\b|\bspeedrun\b|\broblox\b|\bcall of duty\b|\bwarzone\b|\bfnaf\b|\bzelda\b|\bmario\b|\bpokémon\b|\bcounter-?strike\b|\bcs2\b|\bdota\b|\bhalo\b|\bterraria\b|\bstardew\b|\bbaldur'?s gate\b|\bcyberpunk 2077\b|\bdestiny 2\b|\bgenshin\b|\bhonkai\b|world of warcraft|\bfifa\b|\bea fc\b|\bmadden\b|\bnba 2k\b|\bfall guys\b|\bresident evil\b|\bhollow knight\b|\bsilksong\b/i,
  learn: /\bexplained\b|\btutorial\b|\blecture\b|\bdocumentary\b|\bnews\b|\bcrash course\b|\bexplainer\b|\bhistory of\b|\bscience of\b/i, // 「how to」はハウツーの動画が多いので入れない
  ent: /\bprank\b|\bsketch\b|\bstand-?up\b|\bcomedy\b|\bfunny moments\b|\bsnl\b|\bbloopers?\b|\btry not to laugh\b/i,
  entStrong: /\bprank\b|\bsketch\b|\bstand-?up\b|\bcomedy\b|\bsnl\b/i,
  life: /\brecipe\b|\bvlog\b|\broom tour\b|\bhome tour\b|\blife ?hacks?\b|\bday in (?:the|my) life\b|\bmeal prep\b|\bget ready with me\b|\bgrwm\b/i,
  sports: /\bnfl\b|\bnba\b|\bmlb\b|\bnhl\b|\bufc\b|\bsoccer\b|\bfootball\b|\bbaseball\b|\bbasketball\b|\bgolf\b|\btennis\b|\bboxing\b|\bpremier league\b|\bchampions league\b|\bworld cup\b|\bolympics?\b|\btouchdown\b|\bdunk\b/i,
};
// 日本語の語か英語の語のどちらかに当たるか
const either = (ja, en) => ({ test: (s) => ja.test(s) || en.test(s) });
const MUSIC = either(MUSIC_WORDS, EN_WORDS.music), GAME = either(GAME_WORDS, EN_WORDS.game), LEARN = either(LEARN_WORDS, EN_WORDS.learn);
const ENT = either(ENT_WORDS, EN_WORDS.ent), ENT_STR = either(ENT_STRONG, EN_WORDS.entStrong);
const LIFE = either(LIFE_WORDS, EN_WORDS.life), SPORTS = either(SPORTS_WORDS, EN_WORDS.sports);

function packOf(categoryId, vtuber, title = '') {
  const cat = String(categoryId || '');
  // どのパックにも入らないカテゴリー(非営利団体など)は、これまでどおり対象外(Vtuberだけはエンタメに入れる)
  if (!CATEGORY_TO_PACK[cat]) return vtuber ? 'ent' : undefined;
  // 1. タイトルのキーワード
  if (MUSIC.test(title)) return 'music';
  if (cat !== MUSIC_CAT && GAME.test(title)) return 'game';
  if (cat !== MUSIC_CAT && cat !== GAME_CAT && cat !== SPORTS_CAT && LEARN.test(title)) return 'learn';
  if ((ENT_CATS.has(cat) && ENT.test(title)) || (cat === NEWS_CAT && ENT_STR.test(title))) return 'ent';
  if (LIFE_FROM.has(cat) && LIFE.test(title)) return 'life';
  // 2. Vtuber(音楽・ゲームのカテゴリーの動画は、歌やゲーム実況として音楽・ゲームのまま)
  if (vtuber && cat !== MUSIC_CAT && cat !== GAME_CAT) return 'ent';
  // 3. 「ブログ」カテゴリーのスポーツ
  if (cat === BLOG_CAT && SPORTS.test(title)) return 'ent';
  // 4. 投稿者が選んだカテゴリー
  return CATEGORY_TO_PACK[cat];
}

module.exports = { PACKS, CATEGORY_TO_PACK, VTUBER, isVtuber, packOf };
