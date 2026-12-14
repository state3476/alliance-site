# 同盟サイト（ガワ）

王国3476で所属する同盟のためのサイトの枠組みです。所属同盟が決まるまでは「準備中」として表示されます。
GitHub Pages で公開し、名簿は Whiteout Stats API から毎日自動で取得します（同盟タグを設定したあと）。

## ページ

| ページ | 中身 | 更新のしかた |
|---|---|---|
| ホーム | お知らせ、同盟の紹介・役職・方針・活動時間・募集 | `public/content/notices.json`・`alliance.json` を編集 |
| 名簿 | メンバー一覧（階級・地底探検・戦力・炉Lv）＋活動時間・担当・メモ | 自動（毎日 4:10）＋ `members.json` |
| 編成・配置 | 兵器・峡谷の出撃メンバーと補欠、都市配置図へのリンク | `formations.json` を編集 |
| ツール | ツールへのリンク | `tools.json` を編集 |
| 攻略 | 攻略情報のまとめ（第7世代の推奨編成など）。`#/guides/<id>` で個別ページ | `guides.json` を編集（本文は `**太字**` のみ使えます） |

## 同盟が決まったらやること

1. `config.json` の `tag` に同盟タグを入れる（大文字・小文字を区別します）。
2. `public/content/alliance.json` に同盟名・紹介・役職・方針などを入れる。
3. Actions タブで「名簿の更新とサイト公開」を「Run workflow」で1回実行する（翌日からは毎日自動）。

## 最初の設定（公開するまで）

1. 組織 `state3476` に、Public のリポジトリ `alliance-site` としてこの中身を置く（URLは https://state3476.github.io/alliance-site/ 。所属同盟が決まったら、同盟の組織へ移すことも検討）。
2. Settings > Secrets and variables > Actions で `WOS_API_KEY` を登録する（組織の Secrets に1回登録すれば、王国ポータルと共用できます）。
3. Settings > Pages で Source を「GitHub Actions」にする。
4. `main` に push すると公開されます。

1回の更新で使う API の回数は2回です（名簿と、王国の地底探検ランキング）。`tag` が空のあいだは API を使いません。

## 書き方の例

お知らせ（notices.json）
```json
{ "date": "2026-12-20", "title": "兵器の出撃メンバー", "body": "編成・配置ページを見てください。", "pinned": true }
```

名簿の追加情報（members.json）。名前はゲーム内の名前と完全に同じにします。
```json
"く に": { "time": "21時〜24時", "role": "集結主", "note": "" }
```

非公式のファンサイトです。Century Games Pte. Ltd. とは関係ありません。
