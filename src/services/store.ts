import { promises as fs } from "fs";
import path from "path";
import { QuoteRecord } from "../types";

// Local source of truth: one JSON object per line (JSONL).
const STORE_PATH = path.join(process.cwd(), "quotes.jsonl");

export async function saveQuote(record: QuoteRecord): Promise<void> {
  const line = JSON.stringify(record) + "\n";
  await fs.appendFile(STORE_PATH, line, "utf8");
}

// Read the most recent quotes, newest first.
export async function getRecentQuotes(limit: number): Promise<QuoteRecord[]> {
  let data: string;
  try {
    data = await fs.readFile(STORE_PATH, "utf8");
  } catch (err) {
    return []; // file doesn't exist yet
  }

  const lines = data.split("\n").filter((line) => line.length > 0);
  const recent = lines.slice(-limit).reverse();
  return recent.map((line) => JSON.parse(line) as QuoteRecord);
}
