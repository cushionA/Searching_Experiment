# survey-site の改善実験

LLM を使わずに定義を作るときは [自動生成の手順と評価結果](auto/README.md) を参照。依存を入れた後に `npm run survey:experiment` で試せる。

このリポジトリを開いた Codex に `$survey-site でオフライン練習をして、検査結果と保存先を教えて` と依頼する。架空の市の保存ページを使って Codex が `site.json` を作り、検査する。毎回 `survey_results/practice-*/G1-001/` を新しく作るので過去の結果も残る。スキルが候補に出ないときは、リポジトリで新しいセッションを開くか、[SKILL.md](../../.agents/skills/survey-site/SKILL.md) を指定する。

## コマンドで動作を確かめる

Node.js 24.15 以上の 24 系または 26 以上を使う。依存はこのディレクトリ内だけに入る。

```bash
cd experiments/survey-site
npm ci
npm test
npm run demo
```

デモは既製の2定義を同じ入力で検査する。変更前は見出しが見つからず、代わりにページタイトルを取得し、本文は0文字で `warn`。変更後は記事見出しと本文を抽出し、RSS と一覧の2件が一致して `ok`。両方の定義と検査結果は表示された `before/G1-001/` と `after/G1-001/` に残る。

## 何を変えて比べるか

- **スキルの指示**を試すときは [SKILL.md](../../.agents/skills/survey-site/SKILL.md) または [セレクタの選び方](../../.agents/skills/survey-site/references/site-json.md) の一方を変え、別セッションで同じ練習をする。見本の定義を見せずに実行し、`_status.json` の検査回数・中断理由と、`checks.json` の抽出内容を比較する。
- **定義だけ**を試すときは次の例で保存ページと定義をコピーし、途中で `site.json` を編集する。検査は毎回 `checks.json` を更新する。

```bash
mkdir -p survey_results
export SURVEY_RESULTS_DIR=$(mktemp -d survey_results/trial-XXXXXX)
out="$SURVEY_RESULTS_DIR/G1-001"
cp -R fixtures/news "$out"
npm run survey:check -- G1-001
cp "$out/checks.json" "$out/before.json"
# 例として、本文の指定を article から p に変更する
node --input-type=module - "$out/site.json" <<'JS'
import { readFileSync, writeFileSync } from "node:fs";
const file = process.argv[2];
const site = JSON.parse(readFileSync(file, "utf8"));
site.detail.body = ["article p"];
writeFileSync(file, JSON.stringify(site, null, 2) + "\n");
JS
npm run survey:check -- G1-001
diff -u "$out/before.json" "$out/checks.json"
unset SURVEY_RESULTS_DIR
```

`verdict` だけでは誤った記事を拾った場合を見抜けない。期待する記事の URL や日付を先に決め、`observation.seeds[].items` と突き合わせる。見出し、本文文字数、重複除去数、`feedComparisons[].gaps` も確認する。コードの回帰テストは [port.test.ts](survey/port.test.ts) にある。

## 手持ちのページを試す

既定の保存先は `survey_results/{code}/`。別の実験には新しい `SURVEY_RESULTS_DIR` を指定する。生成物は Git の対象外。

- オフラインでは [例](fixtures/news/work/pages.json) に沿って `work/pages.json` に取得日（JST）と URL ごとのファイル名、HTTP ステータスを記録し、同じ場所に UTF-8 の HTML・XML を置く。URL は日付展開後、フラグメントなしの絶対 URL。検査時の未保存ページは `observation` に記録される。任意のフィード候補を読めなかった場合もあるため、照合の成否は `feedComparisons` で確認する。
- 実サイトの取得を依頼された場合は `npm run survey:save -- G1-001 'URL'` で必要な URL を保存する。複数 URL は空白で区切る。初回の取得日を保持し、保存済みの URL を再取得しない。
- [ひな形](fixtures/news/site.json) に沿って `site.json` を作り、`npm run survey:check -- G1-001` で検査する。追加の比較対象には `--feed URL` または `--list URL`、見本の数には `--samples 1` から `3` を指定できる。検査完了時の終了コードは `ng` でも 0。引数やファイルのエラーは 1。
- **`--live` を検査に付けると未保存の URL を取得する。** seed、別ホストを含む記事（各 seed の先頭から最大3件）、フィード候補、子一覧、リダイレクト先が対象になる。取得範囲を限定したいときは `survey:save` で対象だけを保存し、既定のオフライン検査を使う。
- スキルが書く `_status.json` と検査が書く `checks.json` は別ファイル。複数サイトの集約は保存先直下に `sites.json`（[入力形式](survey/summary.ts) の配列）を置き、`npm run survey:summary` で行う。

## 移植範囲

添付の `survey-site-port.zip` から定義スキーマ、日付・URL・タイトルの正規化、判定、集約を移植した。観測処理は実験用の取得・抽出に接続した。元のクローラ本体と専用ライブラリは添付に含まれていないため、本番で同じ抽出結果になるかは別途確認が必要。

静的 HTML、RSS 1.0 / 2.0、Atom に対応する。`browser: "axios"` は Node.js の fetch と jsdom で処理し、プロキシは実行環境の設定を使う。ブラウザ描画、独自ハンドラ、Nimble、PDF 本文の取得・差し替え監視、顧客向け資料の生成は対象外。PDF への直接リンクは種別を判定する。既存の `jse.lab` とは独立しており、発見型探索には従来の手順を使う。
