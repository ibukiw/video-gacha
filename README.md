# 動画ガチャ for YouTube(非公式)

YouTube の動画がカプセルに入って出てくるガチャです。再生数でレア度が決まります。
日本語版(日本の動画)と English版(英語圏の英語の動画)を切り替えられます。

- 図鑑・飾り棚・限界突破・実績99個・ポイント交換所
- 記録はブラウザ(localStorage)に保存。ファイルに書き出して別の端末に引き継げる

## しくみ

```
GitHub Actions(毎日) ── update.js ──> YouTube Data API
        │                                (検索・急上昇・動画とチャンネルの情報)
        ▼
public/data/pool-ja.json・pool-en.json(動画のプール)
        │
        ▼
GitHub Pages ── public/index.html(抽選・図鑑・検索はブラウザで行う)
```

- YouTube Data API の検索は1回100ユニットと高価なので、ガチャのたびには呼びません。1日1回まとめて動画を集めて「プール」に貯め、ガチャはブラウザがプールから引きます。
- YouTube API の規約(取得したデータは30日以内に新しくする)を守るため、取得から20日を過ぎた動画は毎日の更新で取り直します。取り直せなかった動画(削除・非公開など)はプールから消します。
- APIキーは GitHub の Secrets に入れるので、公開されません。

| ファイル | 役割 |
|---|---|
| `public/index.html` | ページ(画面・抽選・図鑑・実績) |
| `public/data/` | 動画のプール(毎日更新) |
| `update.js` | プールを更新するスクリプト(GitHub Actions が実行) |
| `collector.js` | YouTube API を呼んで動画を集める処理 |
| `classify.js` | 動画をどのマシン(ジャンル)に入れるかの判定 |
| `server.js` | 手元で確認するための、ファイルを配るだけのサーバー |
| `data/` | 補充の記録・チャンネル登録者数のキャッシュ |
| `.github/workflows/update.yml` | 毎日の更新と GitHub Pages への公開 |

## GitHub Pages で公開する

1. GitHub で新しいリポジトリを作り、このフォルダの中身を push します(`.gitignore` により `.env` と音源ファイルは入りません)。
2. リポジトリの **Settings → Secrets and variables → Actions → New repository secret** で、名前 `YOUTUBE_API_KEY`、値に APIキーを登録します。
3. **Settings → Pages** の **Source** を **GitHub Actions** にします。
4. **Actions** タブの「Update and deploy」で **Run workflow** を押すと、プールを更新して公開します。以後は毎日 日本時間17:30ごろに自動で更新されます。
5. 公開先は `https://アカウント名.github.io/リポジトリ名/` です。

## 手元で動かす

Node.js 20 以上が必要です(依存パッケージはありません)。

```
cp .env.example .env            # .env に YOUTUBE_API_KEY を書く
node --env-file=.env update.js  # プールを更新する(--max-searches 2 で検索を2回までにできる)
node server.js                  # http://localhost:3000 で開く(APIキーは不要)
```

## 音について

BGM・効果音の配布元(甘茶の音楽工房・BGMer・OpenTracks・効果音ラボ)は、音源ファイルの再配布を禁止しています。
そのため音源ファイル(`public/audio/`)はリポジトリに入れておらず、公開版は音なしで動きます。
手元で `public/audio/` に音源を置くと、BGM・効果音が鳴ります(置き方は `public/audio/CREDITS.txt`)。

## 注意

本サイトは YouTube・Google とは無関係の非公式サイトです。動画情報は YouTube Data API を利用して取得しています。
