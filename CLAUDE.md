# ツーリングスタンプカード（touring-stamp-card）

バイクツーリング用の個人Webアプリ。道の駅・ダム・牧場でスタンプを集める（2026年12月に「ツーリング御朱印帳」から改名。DB名・localStorage・書き出しの識別子は互換のため goshuin のまま）。GitHub Pagesで公開し、スマホ（Brave）からホーム画面に追加して使っている。

- 公開URL: https://dualshock32146-maker.github.io/touring-stamp-card/
- 対象地域: 関東1都6県＋山梨・静岡（今後全国へ拡張予定）

## 構成

- `index.html` — 配信される本体。**直接編集しない**。`tools/template.html` から生成する
- `tools/template.html` — アプリ本体（HTML/CSS/JS、Leaflet 1.9.4）。`__DATA__` にスポットデータが埋め込まれる
- `data/spots.json` — 全スポット（id, c=カテゴリ m道の駅/d ダム/f 牧場, n名前, p都県, t市町村, la/lo座標, r判定半径m, x補足, k ダムカード配布情報, u公式URL）
- `data/damcards.json` — 対象ダム一覧。国交省「ダムカード配布場所一覧」（2026年1月16日版 xlsx で選定、配布場所・注意は2026年10月1日版で更新）のうち対象都県のもの＝見学者を受け入れているダムだけを採用。湖沼・水路・調節池は除外、田代ダム（一般車通行不可の林道の先）も除外。`w01` があれば国土数値情報W01の属性・座標を使う
- `data/ranches.json` — 手動選定した観光牧場リスト（id固定・名前・住所・座標・注意書き note）。2026年11月に営業状況を確認済み、12月に閉園・新規開業の情報がないことを再確認（赤城クローネンベルクは2017年閉園のため除外）
- `data/yomi.json` — 検索用の読み（名前→ひらがな。道の駅は「道の駅」を除いた名前がキー、複数の読みは `|` 区切り）。名前がかなだけのものは不要。手で校正済み。build_html.py が spots に `y` として付ける
- `data/michi_updates.json` — P35-18（2018年）以降の道の駅の変化（新規 add・改名 rename・登録終了 closed）。国交省「道の駅」一覧 list.xlsx と公式サイトの座標で確認（2026年12月）。新しい駅の id は公式サイト views 番号に mv を付けたもの（例 mv22524）で、既存の m○○ はずらさない。登録終了の駅は `z:1` を付け、記録がある場合だけ表示・集計
- `tools/michi_updates.py` — michi_updates.json を spots に反映（build_data.py から呼ぶ。単体実行で data/spots.json をその場で更新できる）
- `tools/update_damcards.py` — ダムカード一覧の新しい版（xlsx）で damcards.json の配布場所・注意と spots.json の k を更新。一覧の番号は版ごとにずれるので、W01 と対応しないダム（dk○○）は `sid` でidを固定している（build_data.py も sid を優先）
- `tools/fetch_sources.sh` — 国土数値情報（道の駅P35-18、ダムW01-14）をraw/へ取得
- `tools/build_data.py` — raw/・damcards.json・ranches.json から data/spots.json を生成（対象都県はファイル内の `P`）
- `tools/geocode_ranches.py` — 牧場リストを住所から座標化（地理院API＋Nominatim）
- `tools/build_html.py` — template + spots.json → index.html
- `js/ride.js` — 「ライド」タブ。一日のライドを、出発地と立ち寄った場所（その日のスタンプから自動で入る）から道路上の推定距離・時間（Valhalla、FOSSGIS公開サーバー、motorcycle。1回10地点までなので9区間ずつ分けて問い合わせ）を出し、写真・メモと一緒に残す。立ち寄り地はアプリ内の検索（spots＋SIGHTS）のほか、「ネットで探す」でOSMのNominatim（入力中には問い合わせず、ボタンか改行のときだけ）からお店・温泉・住所も足せる。見つからない店は「名前と住所で足す」（住所は地理院 AddressSearch で座標化、〒・「日本、」は除去）。地図タップの地点は Nominatim reverse で名前を入れ、名前はタップで書き換え可。ビルド不要でそのまま配信。本体の `window.G`（rides・putRide・stamps など）を使う。出発地は前回の設定（localStorage `goshuin-ride-start`、なければ旧旅程タブの `goshuin-route` の出発地）を初期値に。2026年12月に旧「旅程」タブ（ルート設計・首都高・TomTom渋滞）は使わないとのことで削除した
- `js/sights.js` — 名所・峠・グルメ・温泉など（SIGHTS。都内は旧 tokyo-touring-route から移植、ほかの8県は2026年12月に追加し座標を Nominatim で照合。10番目の要素が都県で、省略時は東京都。座標は概略）。地図タブの「スポット」「温泉」ボタンで重ねて表示（はじめは非表示、選択は localStorage `goshuin-extra`。都県の絞り込みにも従う）。高速からしか入れない場所は `HW_ONLY` に注記。2026年12月に営業状況を確認し、休業中で再開未定のおがわ温泉 花和楽の湯を外した（一時休館は note に【休館中】と書く）。スタンプの対象ではない。ライド記録の出発地候補 `STARTS` もここ

## 更新手順

```
sh tools/fetch_sources.sh        # データを入れ直すときだけ
python3 tools/build_data.py      # 要 pyshp
python3 tools/build_html.py
```
変更後は index.html も一緒にコミットする（Pagesはmainのルートを配信）。

## ブランチ運用

- 変更は作業用ブランチを使わず、直接 main にコミット・プッシュしてよい（オーナーの了承済み）。main に入ると数分で公開アプリに反映されるので、プッシュ前にスマホ幅で動作確認する
- ただし spots.json の作り直しなど、スポットidがずれて既存の記録と対応しなくなるおそれがある変更は、作業用ブランチに置いて確認を取ってから main に入れる

## 仕様メモ

- スタンプ: 2026年12月から現在地での判定をやめ、いつも手動で押す（スマホの現在地が安定しないため）。「スタンプを押す」で写真・ひとこと・訪れた日時（初期値は今、あとから記録するときは変える）の入力欄を出す。新しい記録は manual:true。以前の現地判定の記録（dist あり）は詳細に「現地で記録（距離）」と出る。「記」の印はやめた。現在地（getPos）は地図の現在地ボタンとライド記録だけで使う
- 現在地（`getPos`）: アプリを開いている間は watchPosition でGPSを温め、新しく精度のよい位置があれば即使う。なければ最大20秒測って一番精度のよい位置、GPSがつかめなければ精度を落とした測位（基地局・Wi-Fi）を使う。Googleマップの現在地はブラウザからは読めない
- スタンプカード形式: 1スポットに何回でもスタンプを押せる（10マスずつのカード）。1回ごとに日時・距離・メモ・写真（複数枚、あとから足せる）を記録し、回ごとに消せる。達成率・地図の「獲得済み」は1回以上押したスポット数
- 実績: template の `ACH`。スタンプの記録から毎回計算し、localStorage `goshuin-ach` にお知らせ済み（seen）と称号（title）だけ保存。都県で10か所（10未満の都県は全部）→ その都県のスタンプが金縁、九都県踏破 → ヘッダーの印が金色。ライド記録の合計距離の実績もある。secret は解除までヒントだけ表示。新しく解除するとスタンプ保存後にお知らせ（初回起動時に満たしているものは黙ってお知らせ済みにする）
- 記録は端末のIndexedDB（DB名 `goshuin` v3、ストア `stamps`：key=`スポットid:時刻`、id にインデックス、photos は Blob の配列、u=更新時刻、ph=写真のハッシュ）に保存。サーバーには送らない（同期をオンにしたときだけ本人のGoogleドライブへ）。v1 の `visits` ストア（1スポット1件・photo 1枚）は開いたときに stamps へ写し、念のため残している。本体では `stamps`（id→配列）と `visits`（id→最初の回）を持ち、ride.js は `G.stamps` を使う。達成タブからJSONで書き出し（ver:2、stamps）/読み込み（ver:1 の visits にも対応）。ライド記録はストア `rides`（key=`r:作成時刻`、date・title・memo・start・back・hw・stops・km・sec・geo（経路の点、1500点まで）・photos・u・ph）
- 同期（任意）: 本人のGoogleドライブのアプリ専用フォルダ（appDataFolder、スコープ drive.appdata のみ）。Google Cloud プロジェクト touring-stamp-card の OAuth クライアントID（ウェブ、生成元 https://dualshock32146-maker.github.io、template の `GCID`。シークレットは使わない）で Google Identity Services のトークン（1時間）を取る。ドライブには stamps.json（スタンプ stamps とライド rides のメタ情報、消した記録 del）と写真 ph-<SHA-256先頭32桁>.jpg。回ごとに u の新しいほうを採用、del の時刻が u 以降なら消す。端末側の状態は localStorage `goshuin-sync`。トークンが切れるとヘッダーに「同期する」ボタン（ポップアップはタップからでないと開けないため自動ではログインし直さない）。称号は同期しない
- spotのidは道の駅=P35の行番号（m123）、ダム=W01の行番号（d530）またはダムカード番号（dk220）、牧場=ranches.jsonのid（f0）。データを作り直すとidがずれて既存の記録と対応しなくなるので、作り直すときはid対応に注意
- 地図: 標準はOpenStreetMapタイル、切替で地理院（標準/淡色/航空写真）。Googleマップのタイルは規約上使わない
- 利用者はスマホ中心。タップ領域は大きめに、文言は日本語
- 雨雲レーダー: 気象庁 jmatile。現在（ナウキャスト実況 N1 の最新のみ。過去は不要とのことで出さない）→1時間先（ナウキャスト予報 N2）→約15時間先（降水短時間予報 rasrf、immed→none の順）を時刻スライダー・再生で追う。`radarLayer()` は地図タブで使う
