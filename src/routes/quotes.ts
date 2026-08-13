import { Router, Request, Response } from "express";
import { getRecentQuotes } from "../services/store";

const router = Router();

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

router.get("/quotes", async (_req: Request, res: Response) => {
  try {
    const quotes = await getRecentQuotes(5);

    const items = quotes
      .map(
        (q) => `
        <div class="quote">
          <div class="meta">${escapeHtml(q.time)} &middot; ${escapeHtml(q.from)}</div>
          <div class="message"><b>Asked:</b> ${escapeHtml(q.message)}</div>
          <pre>${escapeHtml(q.quote)}</pre>
        </div>`
      )
      .join("");

    const body = quotes.length
      ? items
      : "<p>No quotes yet. Send a message to the bot to create one.</p>";

    res.send(`<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Recent Quotes</title>
    <style>
      body { font-family: system-ui, sans-serif; max-width: 700px; margin: 2rem auto; padding: 0 1rem; }
      h1 { font-size: 1.4rem; }
      .quote { border: 1px solid #ddd; border-radius: 8px; padding: 1rem; margin-bottom: 1rem; }
      .meta { color: #666; font-size: 0.85rem; margin-bottom: 0.5rem; }
      .message { margin-bottom: 0.5rem; }
      pre { background: #f6f6f6; padding: 0.75rem; border-radius: 6px; white-space: pre-wrap; }
    </style>
  </head>
  <body>
    <h1>Last 5 Quotes</h1>
    ${body}
  </body>
</html>`);
  } catch (err) {
    console.error("Error loading quotes:", err);
    res.status(500).send("Error loading quotes");
  }
});

export default router;
