import { QuoteRecord } from "../types";

// Google service-account keys are blocked by an org policy, so instead of the
// Sheets API we POST each quote to an Apps Script web app bound to the Sheet.
const WEBHOOK_URL = process.env.SHEET_WEBHOOK_URL;
const WEBHOOK_TOKEN = process.env.SHEET_WEBHOOK_TOKEN;

function isConfigured(): boolean {
  if (!WEBHOOK_URL) {
    return false;
  }
  return true;
}

// Append one quote as a new row. Errors are logged, not thrown, so a Sheets
// problem never blocks the reply to the customer.
export async function appendQuote(record: QuoteRecord): Promise<void> {
  if (!isConfigured()) {
    console.error("SHEET_WEBHOOK_URL not set — skipping Google Sheet mirror");
    return;
  }

  const payload = {
    token: WEBHOOK_TOKEN,
    time: record.time,
    from: record.from,
    message: record.message,
    quote: record.quote,
  };

  try {
    const response = await fetch(WEBHOOK_URL as string, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      redirect: "follow",
    });

    if (!response.ok) {
      const text = await response.text();
      console.error("Google Sheet mirror failed:", response.status, text);
      return;
    }

    console.log("Quote mirrored to Google Sheet");
  } catch (err) {
    console.error("Failed to store quote in Google Sheet:", err);
  }
}
