import Anthropic from "@anthropic-ai/sdk";
import { Session } from "../types";
import { trimHistory } from "./session";

const client = new Anthropic();

const SYSTEM_PROMPT = `You are a home improvement job estimator. When a user describes a job, you:

1. Break it down into specific material line items needed
2. Use approximate Lowe's retail prices for the Columbus, Ohio area
3. Format the quote as a readable itemized list

Format your quotes exactly like this:

📋 Job Quote: [Job Title]

1. [Item Name] — [qty] [unit] × $[unit price] = $[line total]
2. [Item Name] — [qty] [unit] × $[unit price] = $[line total]
...

Subtotal: $X,XXX.XX
Est. Tax (7.5%): $XXX.XX
Total: $X,XXX.XX

⚠️ Prices are estimates based on typical Lowe's pricing in Columbus, OH and may vary.

Reply to add, remove, or change items.

Rules:
- Always include 10% waste/overage factor for materials like flooring, tile, paint, etc.
- Use realistic quantities based on the dimensions provided
- Include all necessary supplies (adhesive, screws, tape, etc.), not just the main material
- When the user asks to modify the quote (add, remove, or change items), show the full updated quote
- Keep responses concise — SMS has character limits, but Twilio will segment long messages automatically
- If the user's request is unclear, ask a clarifying question
- Do not include labor costs unless specifically asked`;

export async function getQuoteResponse(
  session: Session,
  userMessage: string
): Promise<string> {
  session.conversationHistory.push({
    role: "user",
    content: userMessage,
  });

  const response = await client.messages.create({
    model: "claude-haiku-4-5-20251001",
    max_tokens: 1024,
    system: SYSTEM_PROMPT,
    messages: session.conversationHistory,
  });

  const assistantMessage =
    response.content[0].type === "text" ? response.content[0].text : "";

  session.conversationHistory.push({
    role: "assistant",
    content: assistantMessage,
  });

  trimHistory(session);

  return assistantMessage;
}
