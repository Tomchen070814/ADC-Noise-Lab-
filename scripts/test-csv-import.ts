import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { dataSetFromText } from "../src/lib/csv-parser";

const fixturePaths = process.argv.slice(2);
const fixtures = fixturePaths.length
  ? await Promise.all(
      fixturePaths.map(async (fixture) => ({
        name: basename(fixture),
        text: await readFile(fixture, "utf8"),
      })),
    )
  : [
      {
        name: "synthetic-x-y.csv",
        text: [
          "x0000,y0000",
          ...Array.from({ length: 256 }, (_, index) => {
            const signal =
              Math.sin((2 * Math.PI * index) / 32) * 1e-4 +
              Math.cos((2 * Math.PI * index) / 11) * 1e-6;
            return `${index},${signal.toExponential(12)}`;
          }),
        ].join("\n"),
      },
    ];

for (const fixture of fixtures) {
  const parsed = dataSetFromText(fixture.text, fixture.name);
  if (parsed.headers[parsed.signalColumn] !== "y0000") {
    throw new Error(
      `${fixture.name}: expected y0000, selected ${parsed.headers[parsed.signalColumn]}`,
    );
  }
  if (parsed.values.length < 100) {
    throw new Error(`${fixture.name}: too few numeric signal samples`);
  }
  if (Math.abs(parsed.values[0]) > 1) {
    throw new Error(`${fixture.name}: index column was parsed as signal data`);
  }
  console.log(
    `${fixture.name}: ${parsed.values.length} samples, ${parsed.headers[parsed.signalColumn]} selected`,
  );
}
