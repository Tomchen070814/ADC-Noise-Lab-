export type DataSet = {
  name: string;
  values: number[];
  headers: string[];
  rows: string[][];
  signalColumn: number;
  droppedRows: number;
};

export function parseDelimited(text: string) {
  const normalized = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const firstUsefulLine =
    normalized.split("\n").find((line) => line.trim().length) ?? "";
  const candidates = [",", "\t", ";"];
  const delimiter = candidates
    .map((candidate) => ({
      candidate,
      count: firstUsefulLine.split(candidate).length - 1,
    }))
    .sort((a, b) => b.count - a.count)[0]?.candidate;

  const activeDelimiter =
    delimiter && firstUsefulLine.includes(delimiter) ? delimiter : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;

  for (let index = 0; index < normalized.length; index += 1) {
    const character = normalized[index];
    const next = normalized[index + 1];
    if (character === '"') {
      if (quoted && next === '"') {
        cell += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (character === activeDelimiter && !quoted) {
      row.push(cell.trim());
      cell = "";
    } else if (character === "\n" && !quoted) {
      row.push(cell.trim());
      if (row.some((entry) => entry.length)) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += character;
    }
  }
  row.push(cell.trim());
  if (row.some((entry) => entry.length)) rows.push(row);
  return rows;
}

export function parseNumber(raw: string) {
  const cleaned = raw
    .trim()
    .replace(/\s+/g, "")
    .replace(/[−–—]/g, "-")
    .replace(/(?<=\d),(?=\d{3}(?:\D|$))/g, "");
  if (!cleaned.length) return null;
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : null;
}

function sequentialIndexPenalty(values: number[]) {
  if (values.length < 8) return 0;
  const sample = values.slice(0, 4096);
  const deltas = sample.slice(1).map((value, index) => value - sample[index]);
  const scale = Math.max(...deltas.map(Math.abs), 1);
  const firstDelta = deltas[0];
  const sameStepRatio =
    deltas.filter(
      (delta) => Math.abs(delta - firstDelta) <= Math.max(scale * 1e-9, 1e-12),
    ).length / deltas.length;
  const monotonicRatio =
    Math.max(
      deltas.filter((delta) => delta > 0).length,
      deltas.filter((delta) => delta < 0).length,
    ) / deltas.length;
  if (sameStepRatio > 0.98) return 0.55;
  if (monotonicRatio > 0.995) return 0.18;
  return 0;
}

function signalColumnScore(
  header: string,
  rows: string[][],
  column: number,
) {
  const populated = rows.filter(
    (row) => row[column] !== undefined && row[column] !== "",
  );
  if (!populated.length) return Number.NEGATIVE_INFINITY;

  const numericValues = populated
    .map((row) => parseNumber(row[column]))
    .filter((value): value is number => value !== null);
  const numericRatio = numericValues.length / populated.length;
  const normalizedHeader = header.trim().toLowerCase();

  let score = numericRatio;
  if (
    /volt|value|signal|adc|reading|measurement|amplitude|data/.test(
      normalizedHeader,
    )
  ) {
    score += 0.35;
  }
  if (/^y\d*$/.test(normalizedHeader)) score += 0.3;
  if (/^(?:ch|channel)[\s_-]*\d+$/.test(normalizedHeader)) score += 0.15;
  if (
    /^(?:x\d*|index|idx|sample|sample[\s_-]*index|count|timestamp|time|date|row)$/.test(
      normalizedHeader,
    )
  ) {
    score -= 0.35;
  }
  score -= sequentialIndexPenalty(numericValues);
  return score;
}

export function dataSetFromText(text: string, name: string): DataSet {
  const allRows = parseDelimited(text);
  if (!allRows.length) throw new Error("The file is empty.");

  const width = Math.max(...allRows.map((row) => row.length));
  const firstRowNumeric = allRows[0].filter(
    (entry) => parseNumber(entry) !== null,
  ).length;
  const hasHeader = firstRowNumeric < Math.max(1, allRows[0].length * 0.6);
  const headers = hasHeader
    ? Array.from(
        { length: width },
        (_, index) => allRows[0][index] || `Column ${index + 1}`,
      )
    : Array.from({ length: width }, (_, index) => `Column ${index + 1}`);
  const rows = hasHeader ? allRows.slice(1) : allRows;

  const scores = headers.map((header, column) =>
    signalColumnScore(header, rows, column),
  );
  const signalColumn = scores.indexOf(Math.max(...scores));
  const parsed = rows.map((row) => parseNumber(row[signalColumn] ?? ""));
  const values = parsed.filter((value): value is number => value !== null);
  if (values.length < 8) {
    throw new Error(
      "No usable signal column was found. The selected column needs at least 8 numeric samples.",
    );
  }

  return {
    name,
    values,
    headers,
    rows,
    signalColumn,
    droppedRows: parsed.length - values.length,
  };
}

export function valuesForColumn(data: DataSet, column: number) {
  const parsed = data.rows.map((row) => parseNumber(row[column] ?? ""));
  return {
    values: parsed.filter((value): value is number => value !== null),
    droppedRows: parsed.filter((value) => value === null).length,
  };
}
