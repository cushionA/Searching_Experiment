"""ホスト単位の対応ありブートストラップ。抽出処理と独立した補助集計。"""
import collections
import json
import random
import sys
from pathlib import Path


def compare(results, baseline):
    pairs = collections.defaultdict(list)
    for row in results:
        scores = row["scores"]
        pairs[row["host"]].append(scores["adaptive"]["f1"] - scores[baseline]["f1"])
    means = [sum(pair) / len(pair) for pair in pairs.values()]
    n = len(means)
    rng = random.Random(20261212)
    deltas = sorted(sum(rng.choices(means, k=n)) / n for _ in range(10000))
    return dict(hosts=n, delta=sum(means) / n, lower=deltas[249], upper=deltas[9749])


if __name__ == "__main__":
    results = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))["results"]
    print(json.dumps({k: compare(results, k) for k in ["generated", "defuddle"]}, indent=2))
