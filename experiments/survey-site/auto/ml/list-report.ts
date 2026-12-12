import { extractRows } from "../../src/selectors.ts";
import type { ListItem } from "../../src/items.ts";
import type { openPages } from "../../src/pages.ts";
import { inferNextPage } from "../pagination.ts";
import { crosscheck, type Article } from "./crosscheck.ts";
import { listDifferences, nearbyHeading } from "./differences.ts";
import { listOptions } from "./regions.ts";

export async function listReport(
  page: Document,
  pages: Awaited<ReturnType<typeof openPages>>,
  articles: Article[] = [],
  generated?: ListItem[],
) {
  const nextPage = inferNextPage(page);
  const options = listOptions(page, pages.crawlDate);
  const ranked =
    articles.length === 2
      ? crosscheck(page, pages.crawlDate, options, articles)
      : options.map((option) => ({ option, score: option.rule, sampleMatches: undefined }));
  const top = ranked.slice(0, 3);
  const sources = new Map<ListItem, Element>();
  const groups = top.map(
    ({ option }) => extractRows(page, option.list, pages.crawlDate, page.URL, sources).items,
  );
  const listCandidates = await Promise.all(
    top.map(async ({ option, ...scores }, index) => {
      const types = { html: 0, pdf: 0, pdfHint: 0, unknown: 0 };
      for (const item of groups[index]) types[await pages.savedKind(item.url)]++;
      return {
        list: { ...option.list, nextPage },
        kind: option.kind,
        ...scores,
        count: groups[index].length,
        types,
        exampleKeys: option.urls.slice(0, 3),
      };
    }),
  );
  const listDiffs = listDifferences(
    groups.map((items) =>
      items.map((item) => ({
        ...item,
        get heading() {
          const source = sources.get(item);
          return source ? nearbyHeading(source) : undefined;
        },
      })),
    ),
  );
  const generatedUrlRank = generated
    ? groups.findIndex(
        (items) =>
          items.length === generated.length &&
          items.every((item, i) => item.urlKey === generated[i].urlKey),
      ) + 1 || null
    : undefined;
  return { listCandidates, listDiffs, generatedUrlRank };
}
