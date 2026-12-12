"""Compare selectors out of sample. Fit only on other domains, never on the target page."""
import argparse
import json
from pathlib import Path

import numpy as np
from sklearn.ensemble import RandomForestClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import GroupKFold
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler


def domain(host):
    parts = host.lower().split(".")
    # 日本の組織ドメインでは省庁や会社単位でまとめる。
    n = 3 if ".".join(parts[-2:]) in ("go.jp", "or.jp", "co.jp", "gr.jp", "ne.jp", "ac.jp") else 2
    return ".".join(parts[-n:])


def fit(rows):
    domains = np.array([domain(row["host"]) for row in rows])
    options = [(i, c) for i, row in enumerate(rows) for c in row["options"]]
    if not options or len(set(domains)) < 5:
        raise ValueError("5つ以上のドメインと候補が必要です")
    keys = sorted(options[0][1]["x"])
    xs = np.array([[c["x"][k] for k in keys] for _, c in options])
    ys = np.array([c["exact"] for _, c in options])
    parent = np.array([i for i, _ in options])
    models = {
        "logistic": make_pipeline(StandardScaler(), LogisticRegression(max_iter=500)),
        "forest": RandomForestClassifier(n_estimators=100, max_depth=8, min_samples_leaf=2, random_state=42),
    }
    folds = GroupKFold(n_splits=5)
    for fold, (train, test) in enumerate(folds.split(rows, groups=domains)):
        assert not set(domains[train]).intersection(domains[test])
        for i in test:
            rows[i]["fold"] = fold
        train_idx = np.flatnonzero(np.isin(parent, train))
        test_idx = np.flatnonzero(np.isin(parent, test))
        if not len(test_idx):
            continue
        if len(set(ys[train_idx])) < 2:
            raise ValueError("各学習区間に一致と不一致の両方が必要です")
        for name, model in models.items():
            model.fit(xs[train_idx], ys[train_idx])
            scores = model.predict_proba(xs[test_idx])[:, 1]
            for j, score in zip(test_idx, scores, strict=True):
                options[j][1][name] = float(score)


def pick(options, key, abstain=False):
    if not options:
        return None
    top, *others = sorted(options, key=lambda x: -x[key])
    if abstain and (top[key] < 0.5 or (others and top[key] - others[0][key] < 0.2)):
        return None
    return top


def evaluate(rows):
    fit(rows)
    for row in rows:
        options = row.pop("options")
        row["possible"] = any(c["exact"] for c in options)
        row["count"] = len(options)
        top = sorted(options, key=lambda c: -c["rule"])[:3]
        row["shortlist"] = [{"css": c["css"], "exact": c["exact"]} for c in top]
        for key in ("rule", "logistic", "forest"):
            selected = pick(options, key)
            if selected:
                row[key] = {k: selected[k] for k in ("css", "exact", "f1", key)}
            if key != "rule":
                row[key + "Safe"] = pick(options, key, True) is not None

    def measure(key, cautious=False, fallback=False):
        exact = wrong = hold = 0
        for row in rows:
            if key == "baseline" or (fallback and row["baseline"] != "hold"):
                verdict = row["baseline"]
            elif not row.get(key) or (cautious and not row[key + "Safe"]):
                verdict = "hold"
            else:
                verdict = "match" if row[key]["exact"] else "wrong"
            exact += verdict == "match"
            hold += verdict == "hold"
            wrong += verdict == "wrong"
        return dict(exact=exact, wrong=wrong, hold=hold)

    summary = {
        "n": len(rows),
        "domains": len({domain(row["host"]) for row in rows}),
        "possible": sum(row["possible"] for row in rows),
        "top3": sum(any(c["exact"] for c in r["shortlist"]) for r in rows),
        "heldTop3": sum(r["baseline"] == "hold" and any(c["exact"] for c in r["shortlist"]) for r in rows),
        "baseline": measure("baseline"),
        "rule": measure("rule"),
    }
    for key in ("logistic", "forest"):
        summary[key] = measure(key)
        summary[key + "Safe"] = measure(key, True)
        summary[key + "Fallback"] = measure(key, True, True)
    return {"summary": summary, "results": rows}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("data", type=Path)
    parser.add_argument("out", type=Path)
    args = parser.parse_args()
    data = evaluate(json.loads(args.data.read_text()))
    args.out.write_text(json.dumps(data, indent=2, ensure_ascii=False))
    print(json.dumps(data["summary"], indent=2))
