import type { MessageParam } from "@anthropic-ai/sdk/resources/messages";

export interface LineItem {
  name: string;
  quantity: number;
  unitPrice: number;
  unit: string;
}

export interface Quote {
  lineItems: LineItem[];
  subtotal: number;
  tax: number;
  total: number;
}

export interface Session {
  phoneNumber: string;
  conversationHistory: MessageParam[];
  currentQuote: Quote | null;
  lastActivity: number;
}

export interface QuoteRecord {
  time: string;
  from: string;
  message: string;
  quote: string;
}
