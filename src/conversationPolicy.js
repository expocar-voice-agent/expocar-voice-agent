function normalized(value) {
  return String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9\s']/g, " ").replace(/\s+/g, " ").trim();
}

export function isBackchannel(text) {
  return /^(?:(?:si|ok|okay|va bene|certo|capisco|mh|mhm|mm|ah|yes|right|sure|uh huh)\s*)+$/.test(normalized(text));
}

export function updateConversationLanguage(session, text) {
  const clean = normalized(text);
  if (!session || !clean) return;
  if (/\b(?:parliamo|preferisco(?: parlare)?|continuiamo|puo parlare) (?:in )?italiano\b/.test(clean)) {
    session.language = "it";
    return;
  }
  const lastAssistant = normalized(session.transcript?.filter((piece) => piece.speaker === "Martina").at(-1)?.text);
  const offeredEnglish = /\b(?:speak english|in english|parlare inglese)\b/.test(lastAssistant);
  const acceptedEnglish = /^(?:yes|yes please|sure|ok|okay|si|certo|va bene)(?: please)?$/.test(clean);
  const requestedEnglish = /\b(?:can (?:we|you) speak english|i speak english|speak english please|english please|preferisco (?:parlare )?inglese)\b/.test(clean);
  const clearEnglish = /\b(?:is it|does it|how much is|what is the|i would like|i don't speak italian)\b/.test(clean);
  const english = clean.match(/\b(?:please|hello|looking|available|appointment|interested|would|could|thank you|can you|do you|i want|i need|i am|i'm|how much)\b/g) || [];
  const italian = /\b(?:vorrei|avete|volevo|potrebbe|grazie|parlare|cerco|quanto|appuntamento|buongiorno|buonasera)\b/.test(clean);
  if ((offeredEnglish && acceptedEnglish) || requestedEnglish || (!italian && (clearEnglish || new Set(english).size >= 2))) {
    session.language = "en";
  }
}

export function inferConversationLanguage(session) {
  return session?.language === "en" ? "en" : "it";
}
