import { Session } from "../types";

const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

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

function cleanExpiredSessions(): void {
  const now = Date.now();
  for (const [key, session] of sessions) {
    if (now - session.lastActivity > SESSION_TTL_MS) {
      sessions.delete(key);
    }
  }
}
