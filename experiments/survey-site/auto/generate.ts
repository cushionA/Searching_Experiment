import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { RESULTS_DIR } from "../survey/results.ts";
import { generate } from "./generator.ts";

try {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      seed: { type: "string" },
      name: { type: "string" },
      reference: { type: "string" },
      template: { type: "string" },
      work: { type: "string" },
      limit: { type: "string", default: "5" },
    },
  });
  const [code] = positionals;
  if (!values.seed || positionals.length !== 1)
    throw Error(
      "npm run survey:generate -- G1-001 --seed URL [--work DIR] [--template FILE] [--reference URL]",
    );
  const { template, ...result } = await generate({
    code,
    seed: values.seed,
    name: values.name,
    reference: values.reference,
    limit: Number(values.limit),
    output: RESULTS_DIR,
    work: resolve(values.work ?? resolve(RESULTS_DIR, code, "work")),
    previous: values.template ? JSON.parse(await readFile(values.template, "utf8")) : undefined,
  });
  console.log(JSON.stringify(result, null, 2));
} catch (e) {
  console.error(JSON.stringify({ error: e instanceof Error ? e.message : String(e) }));
  process.exitCode = 1;
}
