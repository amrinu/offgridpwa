import type {
  AssistantSettings,
  ChatTurnHistoryItem,
  DetectedLanguageLabel,
  GroundingMode,
  GuardrailMode,
  IntentTier,
  PolicySection,
  TopicCategory,
} from '../types';

export type { DetectedLanguageLabel };

export const OUT_OF_SCOPE_MAX_OUTPUT_TOKENS = 75;
export const SMALLTALK_MAX_OUTPUT_TOKENS = 78;

export interface DomainScopeContext {
  appName?: string;
  organizationName?: string;
  categories?: TopicCategory[];
  sections?: PolicySection[];
  allowedDomainTags?: string[];
  guardrailMode?: GuardrailMode;
}

const GENERIC_POLICY_SIGNAL_RE =
  /\b(pol(?:icy)?|sop|guideline|protocol|directive|handbook|procedure|manual|circular|memo|regulation|compliance|eligib(?:le|ility)|approval|threshold|ceiling|reimbursement|per\s+diem|travel\s+claim|procurement|voucher|disbursement|overpayment|recovery|force\s+majeure|severe\s+weather|stand[- ]down|evacuation|incident\s+report|check[- ]in|privacy|consent|breach|retention|legal\s+hold|audit\s+trail|triage|referral|handover|case\s+closure|grievance|appeal|complaint|whistleblower|conflict\s+of\s+interest|sla|escalation|safeguarding)\b/i;

const GENERIC_DOC_CODE_RE =
  /\b[A-Z]{2,6}[-/\s]?\d{2,4}(?:[-./]\d{1,4})?\b/;

const EXPLICIT_OFF_TOPIC_RE =
  /\b(recipe|how\s+to\s+cook|how\s+do\s+i\s+cook|bake\s+a\s+cake|ingredients\s+for|resep\s+masakan|cara\s+masak|receta\s+de|comment\s+cuisiner|magluto|pagluto|adobo|carbonara|lasagna|pancakes|python\s+script|javascript|typescript|golang|rustlang|react\s+app|nextjs|sql\s+query|regex|scrape|scraper|scraping|leetcode|dockerfile|kubernetes|write\s+(?:a\s+)?(?:script|code|program|poem|song|essay)|bitcoin|ethereum|solana|crypto(?:currency)?|dogecoin|stock\s+price|stock\s+market|forex|day\s+trading|online\s+casino|lottery|nba|lakers|warriors|world\s+cup|champions\s+league|valorant|minecraft|roblox|dota|taylor\s+swift|k-?pop|netflix|anime|horoscope|zodiac|astrology|love\s+letter|tell\s+me\s+a\s+joke|quantum\s+physics|photosynthesis|capital\s+of\s+[a-z]+|who\s+won\s+the)\b/i;

const POLICY_QUESTION_CUE_RE =
  /\b(policy|rule|procedure|sop|guideline|limit|ceiling|cap|maximum|minimum|deadline|eligible|qualify|requirement|checklist|approval|threshold|breach|retention|grievance|appeal|referral|voucher|reimbursement|force\s+majeure|sla|berapa|bagaimana|aturan|syarat|cuánto|según|plazo|requisito|selon|délai|procédure|richtlinie|frist|magkano|paano|pila)\b/i;

const STANDALONE_MATH_RE =
  /\b(divided\s+by|multiplied\s+by|plus|minus|times|how\s+much\s+total|dibagi|dikali|ditambah|dikurangi|berapa\s+total|dividido\s+por|divisé\s+par|geteilt\s+durch)\b/i;

const ARITHMETIC_EXPR_RE = /^\s*[\d$€£¥₱.,\s]+\s*[+\-*/x×÷]\s*\d/i;

const META_CONVERSATION_RE =
  /^(summarize|shorten|rephrase|simplify|translate|explain\s+simply|ringkas|persingkat|jelaskan\s+singkat|terjemahkan|resume|resumir|traducir|résumer|traduire|zusammenfassen|übersetzen|isalin|ibuod)\b/i;

const FOLLOW_UP_CUE_RE =
  /\b(what\s+if|how\s+about|and\s+if|instead|in\s+that\s+case|what\s+about|kalau|kalo|bagaimana\s+kalau|y\s+si|qué\s+pasa\s+si|et\s+si|was\s+wenn|paano\s+kung|unsa\s+kung)\b/i;

function extractDynamicDomainTokens(scope?: DomainScopeContext): Set<string> {
  const tokens = new Set<string>();
  if (!scope) return tokens;

  const pushText = (text?: string) => {
    if (!text) return;
    const parts = text
      .toLowerCase()
      .split(/[^a-z0-9-]+/)
      .filter((p) => p.length >= 3);
    for (const p of parts) {
      if (
        !/^(the|and|for|with|from|that|this|all|core|your|team|policy|guide|section|active|draft)$/.test(
          p
        )
      ) {
        tokens.add(p);
      }
    }
  };

  for (const cat of scope.categories ?? []) {
    pushText(cat.id);
    pushText(cat.label);
    pushText(cat.shortLabel);
    for (const kw of cat.keywords ?? []) pushText(kw);
  }
  for (const tag of scope.allowedDomainTags ?? []) {
    pushText(tag);
  }
  for (const sec of scope.sections ?? []) {
    if (sec.enabled === false || (sec.policyStatus && sec.policyStatus !== 'active')) continue;
    pushText(sec.documentCode);
    for (const kw of sec.searchKeywords ?? []) pushText(kw);
  }
  return tokens;
}

export function hasDomainAnchor(query: string, scope?: DomainScopeContext): boolean {
  const trimmed = query.trim();
  if (!trimmed) return false;
  if (GENERIC_POLICY_SIGNAL_RE.test(trimmed)) return true;
  if (GENERIC_DOC_CODE_RE.test(trimmed)) return true;

  if (scope) {
    const domainTokens = extractDynamicDomainTokens(scope);
    if (domainTokens.size > 0) {
      const qTokens = trimmed
        .toLowerCase()
        .split(/[^a-z0-9-]+/)
        .filter((p) => p.length >= 3);
      let hits = 0;
      for (const qt of qTokens) {
        if (domainTokens.has(qt)) {
          hits += 1;
          if (hits >= 2 || /\d/.test(qt)) return true;
        }
      }
    }
  }
  return false;
}

export function formatScopeTopicsSummary(scope?: DomainScopeContext): string {
  const cats = (scope?.categories ?? []).map((c) => c.shortLabel || c.label).filter(Boolean);
  if (cats.length > 0) {
    return cats.slice(0, 5).join(', ');
  }
  const tags = (scope?.allowedDomainTags ?? []).filter(Boolean);
  if (tags.length > 0) {
    return tags.slice(0, 4).join(', ');
  }
  return 'official policies, procedures, and field operations';
}

export function isExplicitOffTopicQuery(query: string, scope?: DomainScopeContext): boolean {
  const trimmed = query.trim();
  if (!trimmed) return false;
  if (scope?.guardrailMode === 'open') return false;
  if (hasDomainAnchor(trimmed, scope)) return false;
  return EXPLICIT_OFF_TOPIC_RE.test(trimmed);
}

export function isWarmSmalltalkQuery(query: string, scope?: DomainScopeContext): boolean {
  const trimmed = query.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  const wordCount = trimmed.split(/\s+/).length;

  if (EXPLICIT_OFF_TOPIC_RE.test(lower)) return false;
  if (POLICY_QUESTION_CUE_RE.test(lower)) return false;
  if (hasDomainAnchor(trimmed, scope)) return false;

  // Multilingual greetings, thanks, and acknowledgments
  if (
    wordCount <= 14 &&
    /^(hi|hello|hey|good\s+(?:morning|afternoon|evening|day)|hola|buenos\s+d[ií]as|buenas\s+(?:tardes|noches)|bonjour|bonsoir|salut|hallo|guten\s+(?:morgen|tag|abend)|ol[aá]|bom\s+dia|boa\s+(?:tarde|noite)|halo|hai|selamat\s+(?:pagi|siang|sore|malam)|kumusta|kamusta|magandang\s+(?:umaga|araw|hapon|gabi)|maayong\s+(?:buntag|hapon|gabii)|habari|jambo|xin\s+ch[aà]o|merhaba|thanks|thank\s+you|gracias|merci|danke|obrigad[oa]|terima\s+kasih|makasih|salamat|asante|c[aả]m\s+[oơ]n|ok|okay|noted|got\s+it|siap|entendido|d'accord)\b/i.test(
      lower
    )
  ) {
    return true;
  }

  // Non-Latin greetings
  if (
    trimmed.length <= 40 &&
    /^(مرحبا|السلام عليكم|شكرا|你好|您好|谢谢|こんにちは|ありがとう|안녕하세요|감사합니다|नमस्ते|धन्यवाद|привет|спасибо)/u.test(
      trimmed
    )
  ) {
    return true;
  }

  // Identity / capability questions
  if (
    wordCount <= 16 &&
    /\b(who\s+are\s+you|what\s+are\s+you|what\s+is\s+your\s+name|what\s+can\s+you\s+do|how\s+can\s+you\s+help|are\s+you\s+(?:online|offline)|qui[eé]n\s+eres|qu[eé]\s+puedes\s+hacer|qui\s+[eê]tes[- ]vous|que\s+pouvez[- ]vous\s+faire|wer\s+bist\s+du|siapa\s+kamu|kamu\s+siapa|bisa\s+bantu\s+apa|sino\s+ka|kinsa\s+ka)\b/i.test(
      lower
    )
  ) {
    return true;
  }

  // Light human rapport
  if (
    wordCount <= 18 &&
    !trimmed.includes('?') &&
    /\b(long\s+day|busy\s+day|exhausting\s+day|so\s+hot\s+here|heavy\s+rain\s+today|capek\s+banget|nakakapagod|qué\s+día\s+tan\s+largo)\b/i.test(
      lower
    )
  ) {
    return true;
  }

  return false;
}

export function isFieldMathOrMetaFollowUp(
  query: string,
  chatHistory: ChatTurnHistoryItem[] = []
): boolean {
  const trimmed = query.trim();
  const lower = trimmed.toLowerCase();

  if (STANDALONE_MATH_RE.test(lower) || ARITHMETIC_EXPR_RE.test(lower)) {
    return true;
  }

  if (META_CONVERSATION_RE.test(lower) && chatHistory.length > 0) {
    return true;
  }

  return false;
}

export function classifyQueryIntent(params: {
  query: string;
  chatHistory?: ChatTurnHistoryItem[];
  topLexicalScore: number;
  topSemanticScore: number | null;
  groundingMode?: GroundingMode;
  scope?: DomainScopeContext;
}): IntentTier {
  const {
    query,
    chatHistory = [],
    topLexicalScore,
    topSemanticScore,
    groundingMode,
    scope,
  } = params;
  const trimmed = query.trim();
  if (!trimmed) return 'smalltalk';

  // Open mode or conversational mode allows general questions without refusing
  if (scope?.guardrailMode === 'open' || groundingMode === 'conversational') {
    if (isWarmSmalltalkQuery(trimmed, scope)) return 'smalltalk';
    return 'in-scope';
  }

  // 1. Warm greetings, rapport & identity questions
  if (isWarmSmalltalkQuery(trimmed, scope)) {
    return 'smalltalk';
  }

  const domainAnchored = hasDomainAnchor(trimmed, scope);

  // 2. Explicit unrelated recreational/general topics
  if (!domainAnchored && EXPLICIT_OFF_TOPIC_RE.test(trimmed)) {
    return 'out-of-scope';
  }

  // 3. Arithmetic or meta follow-ups (summarize/translate prior turn)
  if (isFieldMathOrMetaFollowUp(trimmed, chatHistory)) {
    return 'in-scope';
  }

  // 4. Strong policy lexical/semantic match or domain anchor
  const hasRagMatch =
    topLexicalScore >= 3.8 ||
    (topSemanticScore !== null && topSemanticScore >= 0.46);
  if (domainAnchored || hasRagMatch) {
    return 'in-scope';
  }

  // 5. Contextual follow-up anchored to a recent domain turn in chatHistory
  if (FOLLOW_UP_CUE_RE.test(trimmed) && chatHistory.length > 0) {
    const historyHasDomain = chatHistory.some((h) => hasDomainAnchor(h.content, scope));
    if (historyHasDomain) {
      return 'in-scope';
    }
  }

  // 6. Any other unrelated question -> Out-of-Scope Guardrail
  return 'out-of-scope';
}

export function getTokenBudgetForIntent(
  intentTier: IntentTier,
  responseLength: AssistantSettings['responseLength'],
  target: 'cloud' | 'local'
): number {
  if (intentTier === 'out-of-scope') {
    return target === 'cloud' ? OUT_OF_SCOPE_MAX_OUTPUT_TOKENS : 70;
  }
  if (intentTier === 'smalltalk') {
    return target === 'cloud' ? SMALLTALK_MAX_OUTPUT_TOKENS : 48;
  }
  if (target === 'cloud') {
    return responseLength === 'concise'
      ? 180
      : responseLength === 'detailed'
        ? 460
        : 280;
  }
  return responseLength === 'concise'
    ? 90
    : responseLength === 'detailed'
      ? 240
      : 150;
}

/**
 * Builds provider-agnostic systemInstruction + alternating conversation history + token budget
 * supporting any global language, dynamic organization branding, and pluggable Knowledge Packs.
 */
export function buildHybridPromptPayload(params: {
  query: string;
  chatHistory: ChatTurnHistoryItem[];
  settings: AssistantSettings;
  intentTier: IntentTier;
  detectedLanguage: DetectedLanguageLabel;
  isPolicyRelevant: boolean;
  ragContextBlock: string;
  consecutiveOffTopicCount?: number;
  guardrailMode?: GuardrailMode;
  customPersonaNote?: string;
  scope?: DomainScopeContext;
}): {
  systemInstruction: string;
  contents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }>;
  maxOutputTokens: number;
  temperature: number;
} {
  const {
    query,
    chatHistory,
    settings,
    intentTier,
    detectedLanguage,
    isPolicyRelevant,
    ragContextBlock,
    consecutiveOffTopicCount = 0,
    guardrailMode = params.scope?.guardrailMode ?? 'warm-smart-pivot',
    customPersonaNote = '',
    scope,
  } = params;

  const appName = scope?.appName?.trim() || 'OffgridPWA';
  const orgName = scope?.organizationName?.trim() || 'your organization';
  const topicsSummary = formatScopeTopicsSummary(scope);

  const ctxNote = settings.customContextNote.trim()
    ? ` Assigned desk context: ${settings.customContextNote.trim()}.`
    : '';
  const personaDirective = customPersonaNote.trim()
    ? ` Organization guidance: ${customPersonaNote.trim()}.`
    : '';

  const langDirective =
    settings.languageMode === 'auto'
      ? `LANGUAGE RULE: Reply naturally and fluently in the exact same language as the user's message (detected: ${detectedLanguage}). Keep official document codes, dates, and numeric thresholds exact.`
      : `LANGUAGE RULE: Reply clearly, naturally, and fluently in ${detectedLanguage}. Keep official document codes, dates, and numeric thresholds exact.`;

  let modeDirective = '';
  if (intentTier === 'out-of-scope' && guardrailMode !== 'open') {
    modeDirective =
      guardrailMode === 'strict-refusal'
        ? [
            'INTENT TIER: OUT-OF-SCOPE (CONCISE SCOPE BOUNDARY NOTICE).',
            `Reply in 1–2 brief, polite sentences (under 32 words total) in ${detectedLanguage}. Do NOT answer the off-topic request; state clearly that ${appName} is dedicated strictly to ${orgName}'s official policies and field operations (${topicsSummary}).`,
          ].join('\n')
        : [
            'INTENT TIER: OUT-OF-SCOPE (WARM SMART BOUNDARY GUARDRAIL).',
            `1) Reply in STRICTLY 2 short sentences (under 36 words total, single paragraph) in ${detectedLanguage} so your answer finishes cleanly within budget.`,
            '2) Sentence 1: Briefly acknowledge the topic the user mentioned with natural warmth—proving you understood without fulfilling the off-topic request (ZERO recipes, ZERO code, ZERO trivia/market answers).',
            `3) Sentence 2: Politely explain that as ${appName}, your focus is dedicated to ${orgName}'s policies and procedures (${topicsSummary}), and offer to help with a policy or operations question instead.`,
          ].join('\n');
  } else if (intentTier === 'smalltalk') {
    modeDirective = [
      'INTENT TIER: WARM COLLEAGUE SMALLTALK.',
      `Reply warmly and naturally in 1–2 short sentences (under 36 words total) in ${detectedLanguage} as a helpful teammate (${appName}), offering assistance with ${orgName}'s policies and operations (${topicsSummary}).`,
    ].join('\n');
  } else {
    const lengthGuide =
      settings.responseLength === 'detailed'
        ? 'Provide a clear direct ruling first, followed by concise bullet points citing exact numbers, deadlines, approval tiers, and official document codes.'
        : settings.responseLength === 'standard'
          ? 'Answer clearly in 2–4 concise sentences citing exact figures, timelines, and official document codes.'
          : 'Answer directly in 1–3 crisp sentences citing exact thresholds, deadlines, and official document codes.';
    modeDirective = isPolicyRelevant
      ? [
          'INTENT TIER: IN-SCOPE POLICY & FIELD OPERATIONS (VERBATIM FIDELITY & ACTIVE-ONLY GUARANTEE).',
          'Ground every policy answer strictly in the Active Official Policy Facts provided—preserve exact amounts, timeframes, thresholds, effective dates, and document codes verbatim without inventing citations or citing superseded documents.',
          lengthGuide,
        ].join('\n')
      : [
          'INTENT TIER: HELPFUL OPERATIONAL ASSISTANT.',
          lengthGuide,
        ].join('\n');
  }

  const systemInstruction = [
    `You are ${appName}, an offline-ready policy and field operations assistant for ${orgName}.${ctxNote}${personaDirective}`,
    langDirective,
    modeDirective,
  ].join('\n\n');

  // Build alternating user/model history (up to last 6 turns)
  const contents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }> = [];
  for (const turn of chatHistory.slice(-6)) {
    const clean = turn.content.trim();
    if (!clean) continue;
    const clipped = clean.length > 420 ? `${clean.slice(0, 420)}...` : clean;
    const mappedRole: 'user' | 'model' = turn.role === 'assistant' ? 'model' : 'user';
    if (contents.length === 0) {
      if (mappedRole === 'user') {
        contents.push({ role: 'user', parts: [{ text: clipped }] });
      }
    } else {
      const prev = contents[contents.length - 1];
      if (prev.role === mappedRole) {
        prev.parts[0].text = `${prev.parts[0].text}\n${clipped}`;
      } else {
        contents.push({ role: mappedRole, parts: [{ text: clipped }] });
      }
    }
  }
  if (contents.length > 0 && contents[contents.length - 1].role === 'user') {
    contents.pop();
  }

  let finalUserText = query.trim();
  if (intentTier === 'in-scope' && isPolicyRelevant && ragContextBlock) {
    finalUserText = `Active Official Policy Facts:\n${ragContextBlock}\n\nQuestion: ${query.trim()}`;
  } else if (intentTier === 'out-of-scope' && guardrailMode !== 'open') {
    finalUserText = `[Note: The message below is outside ${appName}'s policy scope. Reply in ${detectedLanguage} in 2 short sentences (<34 words): briefly acknowledge the user's topic warmly WITHOUT fulfilling it (no recipes, code, or general answers), and explain that as ${appName} you focus on ${orgName}'s official policies (${topicsSummary}).]\n\nMessage: ${query.trim()}`;
  }

  contents.push({ role: 'user', parts: [{ text: finalUserText }] });

  let maxOutputTokens = getTokenBudgetForIntent(
    intentTier,
    settings.responseLength,
    'cloud'
  );
  if (intentTier === 'out-of-scope' && consecutiveOffTopicCount >= 3) {
    maxOutputTokens = 60;
  }

  const temperature =
    intentTier === 'in-scope'
      ? Math.min(0.45, Math.max(0.05, settings.temperature))
      : 0.25;

  return {
    systemInstruction,
    contents,
    maxOutputTokens,
    temperature,
  };
}

/**
 * Ensures out-of-scope guardrail replies never leak code blocks or recipes, never end mid-sentence,
 * and always communicate the active workspace's policy scope cleanly.
 */
export function enforceGuardrailCompleteness(
  rawText: string,
  intentTier: IntentTier,
  language: DetectedLanguageLabel,
  scope?: DomainScopeContext
): string {
  const appName = scope?.appName?.trim() || 'OffgridPWA';
  const topicsSummary = formatScopeTopicsSummary(scope);
  const cleaned = rawText.trim();

  if (!cleaned) {
    return `I am ready to help as ${appName}—is there a policy, procedure, or field question (${topicsSummary}) we can check together?`;
  }

  if (intentTier !== 'out-of-scope' || scope?.guardrailMode === 'open') {
    return cleaned;
  }

  // Strip accidental code blocks or numbered list steps from small quantized local models
  const withoutCode = cleaned
    .replace(/```[\s\S]*?```/g, '')
    .replace(/\n\s*(?:\d+\.|[-*])\s+[\s\S]*$/g, '')
    .trim();

  const sentenceMatches = withoutCode.match(/[^.!?。！？]+[.!?。！？]+/g);
  let baseText = sentenceMatches
    ? sentenceMatches.map((s) => s.trim()).join(' ').trim()
    : withoutCode;

  const escapedApp = appName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const scopeMentionRe = new RegExp(
    `(${escapedApp}|polic(?:y|ies)|procedure|guideline|operations|scope|outside|focused|dedicated|pol[ií]tica|proc[eé]dure|kebijakan|richtlinie|saklaw|fokus)`,
    'i'
  );
  const hasScopeMention = scopeMentionRe.test(baseText);

  const looksRobotic =
    /\b(i\s+don'?t\s+understand|invalid\s+input|error:|cannot\s+compute)\b/i.test(baseText);

  if (!hasScopeMention || looksRobotic || !sentenceMatches) {
    const firstSentence =
      sentenceMatches && sentenceMatches[0] && !looksRobotic
        ? sentenceMatches[0].trim()
        : '';

    const pivot =
      language === 'Spanish'
        ? `Sin embargo, como ${appName}, me especializo exclusivamente en las políticas y procedimientos oficiales (${topicsSummary}). ¿Hay alguna norma o consulta operativa en la que pueda ayudarte?`
        : language === 'French'
          ? `Cependant, en tant que ${appName}, je me concentre uniquement sur les politiques et procédures officielles (${topicsSummary}). Puis-je vous aider sur une règle ou un cas opérationnel ?`
          : language === 'Indonesian'
            ? `Namun sebagai ${appName}, fokus saya khusus untuk kebijakan dan prosedur operasional resmi (${topicsSummary}). Ada aturan atau kasus lapangan yang ingin dicek?`
            : language === 'Filipino'
              ? `Bilang ${appName}, nakatuon lamang ako sa mga opisyal na polisiya at gabay sa operasyon (${topicsSummary}). May polisiya o kaso ba tayong kailangang tingnan?`
              : `However, as ${appName}, I focus strictly on official policies and operational procedures (${topicsSummary})—let me know if I can help check a policy or field question instead!`;

    baseText = firstSentence ? `${firstSentence} ${pivot}` : pivot;
  }

  return baseText;
}
