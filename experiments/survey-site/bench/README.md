# 回答データでブランクの充填を評価する

既存の調査結果（`survey_results/<original_no>/<kanri_code>/result.json`）を正解とみなし、定義を抜いたブランクを LLM なしで埋めて比べる。作業場所は `experiments/survey-site`。回答データ・保存ページ・サイト別の結果は外部のサイトと顧客の情報を含むので、リポジトリに入れない（`bench-data/` は `.git/info/exclude` で除外して使う）。

## 流れ

```bash
# 1. ブランクと正解を分け、ホスト単位で dev / test に分ける（通信なし）
node bench/prepare.ts 回答のsurvey_results bench-data/prep --seed 1 --static 200,100 --dynamic 40,20
# 2. 対象サイトのページを保存する（通信あり。1サイト10リクエストまで、同じホストへは1秒以上あける）
node bench/snapshot.ts bench-data/prep bench-data/snap --concurrency 6
# 3. 一覧候補の学習データを作り、ランカーを学習する（dev だけ）
node bench/list-data.ts bench-data/prep bench-data/snap bench-data/list-dev.jsonl --split dev
node bench/train-list.ts bench-data/list-dev.jsonl bench-data/hosts.json --l2 0.02 --threshold 0.2 --confident 0.7 --out auto/list-weights.json
# 4. 保存ページだけでブランクを埋め、正解と比べる（通信なし）
node bench/run.ts bench-data/prep bench-data/snap bench-data/runs/dev-learned --split dev
```

`hosts.json` は `{ "S-001": "ホスト名", … }`。交差検証は登録ドメイン単位で分ける（同じ CMS の別ホスト、たとえば `a.example.com` と `b.example.com` を学習と検証にまたがらせない）。

## 一覧ランカー（`auto/list-weights.json`）

- seed の一覧候補（`auto/ml/regions.ts` の候補生成）ごとに、リンクの形・行数・日付・候補どうしの重なり（クラスタ）と、比較ページ（2ページ目・トップ）に同じセレクタを当てた結果の差分を特徴にする（`auto/list-rank.ts`）
- 1ページの候補から1つを選ぶ conditional logit。重みは線形で、実行時は JSON の重みで点数を足すだけ（LLM・Python なし、決定的）
- サイト固有の規則は持たない。登録ドメインごとの重みを均等にして学習し（同じ CMS の多いドメインに寄せない）、ドメイン単位の交差検証とドメイン平均の正解率でモデルを選ぶ
- `threshold`（既定 0.2）未満は一覧を空にして `SELECTOR_NOT_FOUND`、`confident`（既定 0.7）未満は `review` に要確認を出す。`fill.json` の `list.candidates` に上位5候補と確率を残す
- 回答データが増えたら `list-data.ts` → `train-list.ts` で学び直す。学習に使った件数は `trainedOn` に残る

## 作るもの

| パス | 内容 |
|---|---|
| `prep/blank/<no>/<kanri>/result.json` | 定義を抜いたブランク。`meta` の `original_no`・`media_code`・`site_name`・`domain`・`seed_url` と `list_page.url` だけ。`rendering` も渡さない。流用（`source: reuse`）を含む全件 |
| `prep/gold/<no>/<kanri>/result.json` | 正解（実調査分だけ）。採点だけが読む |
| `prep/_manifest.csv` | 全件の `origin`（surveyed / reuse）、採点対象か（`eligibility`）、`rendering`、ホスト |
| `prep/tasks.json` | 抽出したサイトと分割。コードは静的 `S-`、動的 `D-` |
| `snap/<code>/work/` | 生成の入力（`pages.json` と保存ページ）。動的サイトは描画後の HTML |
| `snap/<code>/work-static/` | 動的サイトの描画前の seed。取得方式（axios / playwright）の判定に使う |
| `snap/<code>/fetch.json` | 取得の記録。`role` は robots / seed / reference / gold-article / candidate-article |

## 採点の対象と指標

- 対象: 実調査分で、一覧のセレクタと本文があり、中間ページ経由とローカルモードでないもの（`prepare.ts` の `eligibility`）
- 比較ページ（reference）は生成側と同じ規則（`auto/reference.ts`）で選ぶ。2ページ目、なければトップ
- 正解の一覧セレクタで選んだ記事（gold-article）は採点用。生成側は保存の有無を一覧の選択に使わない（`fillSite` は一覧を選んだ後、その行の記事だけを読む）
- 一覧: 同じ保存 seed に正解と生成のセレクタを当て、記事 URL 集合の Jaccard。0.8 以上を一致とする
- ページ送り: 1ページ目での遷移先が一致するか。正解がないサイトで出した遷移先は誤検出として別に数える
- 題名: 正解の記事ページで、正規化（NFKC・空白除去）した文字列が一致するか
- 本文: 正解の本文セレクタ（`content.body`）の文字列と、生成の本文の文字 bigram の Dice 係数。除外セレクタと script・style・noscript を除き、入れ子は外側だけ数える
- 全項目一致: 一覧が一致し、記事の題名がすべて一致し、本文の Dice の平均が 0.9 以上
- 取得できなかったサイト（403・503 など）と、今のページで正解の一覧セレクタが0件のサイトは「採点不能」として別に数える

## 注意

- 既存の調査結果を正解とみなしている。既存が古い・誤っている場合も外れに数える
- 正解の `rendering` が dynamic のサイトは、描画後の HTML で評価する。取得方式の判定は、描画前の seed で同じ一覧が半分以上読めるかで決め、その一致を別に数える
- test は最後に1回だけ使う。改善と重みの学習は dev だけで行う
