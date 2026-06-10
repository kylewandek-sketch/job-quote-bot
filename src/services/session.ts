import { Session } from "../types";

const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

// Keep only the last 2 exchanges (user + assistant) to limit input token cost.
// The most recent quote always lives in this window because every reply
// reprints the full updated quote. Must stay an even number so the trimmed
// history ends on an assistant message and the next request starts with a user
// message (required by the API).
const MAX_HISTORY_MESSAGES = 4;

const sessions = new Map<string, Session>();

export function getOrCreateSession(phoneNumber: string): Session {
  cleanExpiredSessions();

  let session = sessions.get(phoneNumber);
  if (session) {
    session.lastActivity = Date.now();
    return session;
  }

  session = {
    phoneNumber,
    conversationHistory: [],
    currentQuote: null,
    lastActivity: Date.now(),
  };
  sessions.set(phoneNumber, session);
  return session;
}

export function trimHistory(session: Session): void {
  if (session.conversationHistory.length > MAX_HISTORY_MESSAGES) {
    session.conversationHistory = session.conversationHistory.slice(
      -MAX_HISTORY_MESSAGES
    );
  }
}

function cleanExpiredSessions(): void {
  const now = Date.now();
  for (const [key, session] of sessions) {
    if (now - session.lastActivity > SESSION_TTL_MS) {
      sessions.delete(key);
    }
  }
}
