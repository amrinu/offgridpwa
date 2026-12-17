import {
  DEFAULT_TOPIC_CATEGORIES,
  getDefaultFollowUpPrompts,
  isPolicySectionActiveForRag,
  STARTER_POLICY_SECTIONS,
} from '../data/knowledgePack';
import type {
  AssistantSettings,
  ChatTurnHistoryItem,
  CitationRef,
  DetectedLanguageLabel,
  IntentTier,
  LanguageMode,
  PolicySection,
  TopicCategory,
  TopicCategoryId,
} from '../types';
import {
  classifyQueryIntent,
  formatScopeTopicsSummary,
  hasDomainAnchor,
  isExplicitOffTopicQuery,
  isWarmSmalltalkQuery,
  type DomainScopeContext,
} from './intentGuardrail';

export const GLOBAL_LANGUAGE_OPTIONS: ReadonlyArray<{ mode: LanguageMode; label: string }> = [
  { mode: 'auto', label: 'Automatic (Match your language)' },
  { mode: 'en', label: 'English' },
  { mode: 'es', label: 'Spanish (Español)' },
  { mode: 'fr', label: 'French (Français)' },
  { mode: 'de', label: 'German (Deutsch)' },
  { mode: 'pt', label: 'Portuguese (Português)' },
  { mode: 'id', label: 'Indonesian (Bahasa Indonesia)' },
  { mode: 'fil', label: 'Filipino / Tagalog' },
  { mode: 'ar', label: 'Arabic (العربية)' },
  { mode: 'zh', label: 'Chinese (中文)' },
  { mode: 'ja', label: 'Japanese (日本語)' },
  { mode: 'ko', label: 'Korean (한국어)' },
  { mode: 'hi', label: 'Hindi (हिन्दी)' },
  { mode: 'vi', label: 'Vietnamese (Tiếng Việt)' },
  { mode: 'sw', label: 'Swahili (Kiswahili)' },
];

const LANGUAGE_MODE_LABELS: Record<Exclude<LanguageMode, 'auto'>, string> = {
  en: 'English',
  es: 'Spanish',
  fr: 'French',
  de: 'German',
  pt: 'Portuguese',
  id: 'Indonesian',
  fil: 'Filipino',
  ar: 'Arabic',
  zh: 'Chinese',
  ja: 'Japanese',
  ko: 'Korean',
  hi: 'Hindi',
  vi: 'Vietnamese',
  sw: 'Swahili',
};

const STOPWORDS = new Set([
  // English
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'were', 'can', 'may',
  'what', 'when', 'where', 'who', 'whom', 'how', 'does', 'did', 'has', 'have', 'had', 'our',
  'your', 'their', 'into', 'under', 'only', 'also', 'will', 'must', 'shall', 'about', 'after',
  'before', 'during', 'within', 'there', 'which', 'would', 'should', 'could', 'they', 'them',
  // Spanish / French / Portuguese / German
  'los', 'las', 'una', 'unos', 'unas', 'para', 'con', 'por', 'que', 'del', 'como', 'cuando',
  'les', 'des', 'une', 'pour', 'avec', 'dans', 'par', 'qui', 'que', 'est', 'sont', 'nous', 'vous',
  'der', 'die', 'das', 'und', 'für', 'mit', 'von', 'auf', 'ist', 'sind', 'eine', 'einen',
  'com', 'uma', 'pelos', 'pela', 'para', 'como', 'quando', 'sobre',
  // Indonesian / Filipino
  'yang', 'dan', 'atau', 'ini', 'itu', 'untuk', 'dari', 'dengan', 'pada', 'adalah', 'kalau',
  'bagaimana', 'bisa', 'sudah', 'belum', 'berapa', 'apakah', 'tidak', 'boleh', 'harus',
  'ang', 'mga', 'para', 'kung', 'kapag', 'pero', 'kaya', 'paano', 'pwede', 'dapat', 'kailangan',
]);

/**
 * Universal operational & multilingual synonym groups to improve cross-lingual recall
 * across any organization's handbook without locking to a single country or domain.
 */
const UNIVERSAL_SYNONYM_GROUPS: string[][] = [
  ['approval', 'authorize', 'authorization', 'signoff', 'signature', 'spending', 'threshold', 'ceiling', 'limit', 'cap', 'budget', 'procurement'],
  ['emergency', 'disaster', 'storm', 'typhoon', 'hurricane', 'flood', 'earthquake', 'wildfire', 'weather', 'calamity', 'majeure', 'standdown', 'evacuation', 'darurat', 'emergencia', 'urgence'],
  ['privacy', 'gdpr', 'pii', 'personal', 'consent', 'breach', 'leak', 'exposure', 'dpo', 'confidential', 'privacidad', 'datos', 'privasi', 'confidentialite'],
  ['retention', 'archive', 'archiving', 'disposal', 'shred', 'shredding', 'records', 'audit', 'hold', 'expedientes', 'arsip'],
  ['intake', 'eligibility', 'eligible', 'qualify', 'verification', 'identity', 'attestation', 'provisional', 'displaced', 'enrollment', 'duplicate', 'deduplication'],
  ['disbursement', 'payout', 'voucher', 'payment', 'grant', 'benefit', 'overpayment', 'recovery', 'offset', 'refund', 'reissue', 'lost', 'damaged'],
  ['travel', 'perdiem', 'reimbursement', 'expense', 'receipt', 'lodging', 'mileage', 'claim'],
  ['ethics', 'conflict', 'fraud', 'bribery', 'gift', 'whistleblower', 'retaliation', 'recusal', 'misconduct', 'conduct'],
  ['incident', 'injury', 'medical', 'accident', 'collision', 'safety', 'safeguarding', 'duty', 'nearmiss'],
  ['offline', 'satellite', 'vhf', 'radio', 'checkin', 'overdue', 'signal', 'remote', 'connectivity', 'battery'],
  ['triage', 'referral', 'handover', 'warm', 'cold', 'specialist', 'urgent', 'priority', 'sla', 'escalation', 'rujukan'],
  ['outreach', 'training', 'workshop', 'session', 'attendance', 'makeup', 'facilitator', 'participants', 'excused'],
  ['closure', 'graduation', 'transition', 'conference', 'partner', 'stability'],
  ['grievance', 'complaint', 'appeal', 'redress', 'tracking', 'anonymous', 'reclamation', 'reclamacion', 'pengaduan'],
];

const SYNONYM_MAP = new Map<string, Set<string>>();
for (const group of UNIVERSAL_SYNONYM_GROUPS) {
  for (const term of group) {
    let set = SYNONYM_MAP.get(term);
    if (!set) {
      set = new Set<string>();
      SYNONYM_MAP.set(term, set);
    }
    for (const peer of group) {
      if (peer !== term) set.add(peer);
    }
  }
}

export function normalizeToken(raw: string): string {
  const clean = raw
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '');
  if (clean.length <= 1) return clean;
  if (/^\d+$/.test(clean)) return clean;
  if (clean.endsWith('ies') && clean.length > 5) return clean.slice(0, -3) + 'y';
  if (clean.endsWith('ing') && clean.length > 5) return clean.slice(0, -3);
  if (clean.endsWith('ed') && clean.length > 4) return clean.slice(0, -2);
  if (clean.endsWith('es') && clean.length > 4) return clean.slice(0, -2);
  if (clean.endsWith('s') && clean.length > 4 && !clean.endsWith('ss')) {
    return clean.slice(0, -1);
  }
  return clean;
}

/**
 * Extracts normalized canonical document codes from any organization's policy naming convention
 * (e.g., `POL-2026-01`, `SOP-12`, `ISO-27001`, `EMG-2026-01`, `HR-04`, `CIR-2025-11`, `SEC-4.2`).
 */
export function extractCanonicalDocumentCodes(text: string): string[] {
  const found = new Set<string>();
  const matches = text.matchAll(/\b([A-Za-z]{2,6})[-\s]?(\d{2,4})(?:[-./](\d{1,4}))?\b/g);
  for (const m of matches) {
    const prefix = m[1].toLowerCase();
    // Skip ordinary English prepositions/words followed by numbers (e.g. "in 2026", "for 30")
    if (
      /^(the|and|for|with|from|into|over|under|within|after|before|every|than|last|next|past|year|days|hour|usd|eur|gbp|php|per|max|min)$/.test(
        prefix
      )
    ) {
      continue;
    }
    const part2 = m[2];
    const part3 = m[3] || '';
    found.add(`doccode_${prefix}${part2}${part3}`);
  }
  return Array.from(found);
}

export function tokenize(text: string): string[] {
  const prepped = text
    .replace(/(\d),(\d{3})/g, '$1$2')
    .replace(/\bper\s+diem\b/gi, 'perdiem per diem')
    .replace(/\bsign[-\s]?off\b/gi, 'signoff sign off')
    .replace(/\bmake[-\s]?up\b/gi, 'makeup make up')
    .replace(/\bcheck[-\s]?in\b/gi, 'checkin check in')
    .replace(/\bstand[-\s]?down\b/gi, 'standdown stand down')
    .replace(/\bnear[-\s]?miss(?:es)?\b/gi, 'nearmiss near miss');

  const canonicalCodes = extractCanonicalDocumentCodes(prepped);

  const normalizedAscii = prepped
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  const rawParts = normalizedAscii.split(/[^a-z0-9]+/);
  const out: string[] = [...canonicalCodes];
  for (const part of rawParts) {
    if (!part || STOPWORDS.has(part)) continue;
    const norm = normalizeToken(part);
    if (norm && !STOPWORDS.has(norm)) {
      out.push(norm);
    }
  }
  return out;
}

/**
 * Global language detector supporting major non-Latin scripts and major Latin-script languages.
 * Falls back cleanly to English or the most recent user turn language in conversation history.
 */
export function detectUserLanguage(
  query: string,
  chatHistory: ChatTurnHistoryItem[] = []
): DetectedLanguageLabel {
  const detected = detectSingleTextLanguage(query);
  if (detected !== null) return detected;

  if (chatHistory.length > 0) {
    for (let i = chatHistory.length - 1; i >= 0; i -= 1) {
      if (chatHistory[i].role === 'user') {
        const prevLang = detectSingleTextLanguage(chatHistory[i].content);
        if (prevLang !== null) return prevLang;
        break;
      }
    }
  }
  return 'English';
}

function detectSingleTextLanguage(text: string): DetectedLanguageLabel | null {
  const trimmed = text.trim();
  if (!trimmed) return null;

  // 1. Non-Latin scripts (unambiguous)
  if (/[\u0600-\u06FF\u0750-\u077F]/.test(trimmed)) return 'Arabic';
  if (/[\u3040-\u309F\u30A0-\u30FF]/.test(trimmed)) return 'Japanese';
  if (/[\uAC00-\uD7AF\u1100-\u11FF]/.test(trimmed)) return 'Korean';
  if (/[\u4E00-\u9FFF]/.test(trimmed)) return 'Chinese';
  if (/[\u0900-\u097F]/.test(trimmed)) return 'Hindi';
  if (/[\u0400-\u04FF]/.test(trimmed)) return 'Russian';
  if (/[\u0E00-\u0E7F]/.test(trimmed)) return 'Thai';
  if (/[\u0980-\u09FF]/.test(trimmed)) return 'Bengali';
  if (/[\u0370-\u03FF]/.test(trimmed)) return 'Greek';

  const padded = ` ${trimmed.toLowerCase().replace(/[?!.,;:()'"“”‘’]/g, ' ')} `;

  // 2. Vietnamese distinctive diacritics / phrases
  if (
    /[ăđơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/i.test(trimmed) ||
    /\b(bao\s+nhi[eê]u|xin\s+ch[aà]o|c[aả]m\s+[oơ]n|ch[ií]nh\s+s[aá]ch)\b/i.test(padded)
  ) {
    return 'Vietnamese';
  }

  // 3. Turkish distinctive characters / phrases
  if (
    /[ğışİ]/.test(trimmed) ||
    /\b(merhaba|teşekkür|nasıl|nedir|politika|yönetmelik)\b/i.test(padded)
  ) {
    return 'Turkish';
  }

  // 4. Spanish
  if (
    /[¿¡ñ]/.test(trimmed) ||
    countMarkerHits(padded, [
      ' según ', ' segun ', ' cuánto ', ' cuanto ', ' cómo ', ' dónde ', ' cuál ',
      ' gracias ', ' hola ', ' buenos días ', ' buenas tardes ', ' política ',
      ' plazo ', ' requisitos ', ' expedientes ', ' debemos ', ' pueden ', ' puedo ',
      ' necesito ', ' pérdidas ', ' pérdida ', ' dispositivo ', ' reporte ', ' reportar ',
    ]) >= 2 ||
    /\b(según|cuánto|cuántos|cuántas|política|gracias|hola|buenos\s+días|expedientes|debemos)\b/i.test(
      trimmed
    )
  ) {
    return 'Spanish';
  }

  // 5. French
  if (
    /[œç]/.test(trimmed) ||
    countMarkerHits(padded, [
      ' selon ', ' quel ', ' quelle ', ' combien ', ' bonjour ', ' merci ', ' comment ',
      ' délai ', ' réclamation ', ' procédure ', ' politique ', ' devons ', ' nous ',
      ' vous ', ' dans ', ' avec ', ' pour ', ' recours ', ' décision ', ' écrite ',
    ]) >= 2 ||
    /\b(bonjour|merci|combien|délai|réclamation|procédure|devons-nous|est-ce)\b/i.test(trimmed)
  ) {
    return 'French';
  }

  // 6. German
  if (
    /ß/.test(trimmed) ||
    countMarkerHits(padded, [
      ' welche ', ' welcher ', ' richtlinie ', ' antrag ', ' frist ', ' danke ',
      ' hallo ', ' können ', ' müssen ', ' genehmigung ', ' datenschutz ', ' und ',
      ' für ', ' mit ', ' oder ', ' wie ', ' bei ', ' nach ',
    ]) >= 2 ||
    /\b(richtlinie|datenschutz|genehmigung|danke|guten\s+tag|müssen)\b/i.test(trimmed)
  ) {
    return 'German';
  }

  // 7. Portuguese
  if (
    /[ãõ]/.test(trimmed) ||
    countMarkerHits(padded, [
      ' olá ', ' obrigado ', ' obrigada ', ' quanto ', ' qual ', ' política ',
      ' prazo ', ' aprovação ', ' reembolso ', ' você ', ' preciso ', ' como ',
      ' para ', ' com ', ' uma ', ' dos ', ' das ',
    ]) >= 2 ||
    /\b(obrigado|obrigada|aprovação|reembolso|você|olá|bom\s+dia)\b/i.test(trimmed)
  ) {
    return 'Portuguese';
  }

  // 8. Filipino / Cebuano
  if (
    countMarkerHits(padded, [
      ' kumusta ', ' kamusta ', ' salamat ', ' paano ', ' magkano ', ' pwede ', ' puwede ',
      ' kailangan ', ' ang ', ' mga ', ' walang ', ' ilalim ', ' unsa ', ' unsaon ', ' pila ',
      ' dili ', ' walay ', ' maayong ', ' po ', ' opo ',
    ]) >= 2 ||
    /\b(kumusta|kamusta|magkano|paano|salamat|puwede|pwede|kailangan|unsaon|maayong)\b/i.test(
      trimmed
    )
  ) {
    return 'Filipino';
  }

  // 9. Indonesian / Malay
  if (
    countMarkerHits(padded, [
      ' berapa ', ' apakah ', ' gimana ', ' bagaimana ', ' berdasarkan ', ' kalau ', ' kalo ',
      ' kamu ', ' siapa ', ' terima kasih ', ' makasih ', ' halo ', ' aturan ', ' syarat ',
      ' boleh ', ' bisa ', ' batas ', ' waktu ', ' kasus ', ' rujukan ', ' yang ', ' dan ',
      ' untuk ', ' dari ', ' dengan ', ' tidak ', ' dibagi ', ' dikali ',
    ]) >= 2 ||
    /\b(berdasarkan|bagaimana|berapa|apakah|terima\s+kasih|makasih|rujukan|kebijakan|dibagi)\b/i.test(
      trimmed
    )
  ) {
    return 'Indonesian';
  }

  // 10. Swahili
  if (
    countMarkerHits(padded, [
      ' habari ', ' asante ', ' jambo ', ' tafadhali ', ' vipi ', ' ngapi ',
      ' sera ', ' sheria ', ' msaada ', ' kwa ', ' katika ', ' na ',
    ]) >= 2 ||
    /\b(habari|asante|tafadhali|jambo)\b/i.test(trimmed)
  ) {
    return 'Swahili';
  }

  // Clear English markers
  if (
    /\b(what|how|when|where|who|why|which|does|is|are|can|could|would|should|if|the|with|without|under|for|hello|hi|thanks|thank)\b/i.test(
      trimmed
    )
  ) {
    return 'English';
  }

  return null;
}

function countMarkerHits(paddedLower: string, markers: string[]): number {
  let hits = 0;
  for (const m of markers) {
    if (paddedLower.includes(m)) hits += 1;
  }
  return hits;
}

export function resolveTargetLanguage(
  languageMode: LanguageMode,
  query: string,
  chatHistory: ChatTurnHistoryItem[] = []
): DetectedLanguageLabel {
  if (languageMode !== 'auto' && languageMode in LANGUAGE_MODE_LABELS) {
    return LANGUAGE_MODE_LABELS[languageMode];
  }
  return detectUserLanguage(query, chatHistory);
}

function isPureConversationalOrMath(query: string, scope?: DomainScopeContext): boolean {
  const trimmed = query.trim();
  const lower = trimmed.toLowerCase();
  if (hasDomainAnchor(trimmed, scope)) return false;

  if (isWarmSmalltalkQuery(trimmed, scope)) {
    return true;
  }

  if (
    /\b(divided by|multiplied by|plus|minus|how much total|dibagi|dikali|ditambah|dikurangi|berapa total)\b/i.test(
      lower
    ) ||
    /^\s*\d[\d.,]*\s*[\+\-\*\/x÷]\s*\d/.test(lower)
  ) {
    return true;
  }

  if (
    /^(summarize|shorten|rephrase|simplify|translate|ringkas|persingkat|terjemahkan|resumir|résumer)\b/i.test(
      lower
    )
  ) {
    return true;
  }

  return false;
}

interface IndexedDoc {
  section: PolicySection;
  termFreq: Map<string, number>;
  docLen: number;
  embeddingText: string;
  canonicalCodeTokens: Set<string>;
  titleTokens: Set<string>;
}

export class HybridKnowledgeRetriever {
  private docs: IndexedDoc[] = [];
  private docFreq = new Map<string, number>();
  private avgDocLen = 1;
  private embeddings = new Map<string, Float32Array>();

  constructor(sections: PolicySection[] = STARTER_POLICY_SECTIONS) {
    // HARD RAG EXCLUSION: superseded, draft, or disabled sections NEVER enter the retrieval index
    this.buildIndex(sections.filter(isPolicySectionActiveForRag));
  }

  public updateSections(sections: PolicySection[]): void {
    const active = sections.filter(isPolicySectionActiveForRag);
    const prevTexts = new Map<string, string>();
    for (const d of this.docs) {
      prevTexts.set(d.section.id, d.embeddingText);
    }

    this.docFreq.clear();
    this.buildIndex(active);

    const nextIds = new Set(this.docs.map((d) => d.section.id));
    for (const id of Array.from(this.embeddings.keys())) {
      if (!nextIds.has(id)) {
        this.embeddings.delete(id);
      }
    }
    for (const d of this.docs) {
      if (prevTexts.get(d.section.id) !== d.embeddingText) {
        this.embeddings.delete(d.section.id);
      }
    }
  }

  public hasEmbeddingFor(sectionId: string): boolean {
    return this.embeddings.has(sectionId);
  }

  private buildIndex(sections: PolicySection[]): void {
    let totalLen = 0;
    this.docs = sections.map((sec) => {
      const weightedCorpus = [
        sec.documentCode,
        sec.documentCode,
        sec.documentCode,
        sec.sectionTitle,
        sec.sectionTitle,
        sec.sectionTitle,
        sec.documentTitle,
        sec.categoryLabel,
        sec.searchKeywords.join(' '),
        sec.searchKeywords.join(' '),
        sec.searchKeywords.join(' '),
        sec.summary,
        sec.summary,
        sec.keyRules.join(' '),
        sec.exceptionsAndEdgeCases.join(' '),
        sec.fieldChecklist.join(' '),
        sec.fullMarkdown,
      ].join(' ');

      const tokens = tokenize(weightedCorpus);
      const tf = new Map<string, number>();
      for (const tok of tokens) {
        tf.set(tok, (tf.get(tok) ?? 0) + 1);
      }
      for (const uniqueTok of tf.keys()) {
        this.docFreq.set(uniqueTok, (this.docFreq.get(uniqueTok) ?? 0) + 1);
      }
      totalLen += tokens.length;

      const canonicalCodeTokens = new Set(extractCanonicalDocumentCodes(sec.documentCode));
      const titleTokens = new Set(tokenize(sec.sectionTitle));

      const embeddingText = [
        `${sec.categoryLabel} — ${sec.documentCode}: ${sec.sectionTitle}.`,
        sec.summary,
        sec.keyRules.slice(0, 3).join(' '),
        `Keywords: ${sec.searchKeywords.join(', ')}`,
      ].join(' ');

      return {
        section: sec,
        termFreq: tf,
        docLen: tokens.length,
        embeddingText,
        canonicalCodeTokens,
        titleTokens,
      };
    });

    this.avgDocLen = Math.max(1, totalLen / Math.max(1, this.docs.length));
  }

  public getSections(): PolicySection[] {
    return this.docs.map((d) => d.section);
  }

  public getEmbeddingInputs(): Array<{ id: string; text: string }> {
    return this.docs.map((d) => ({ id: d.section.id, text: d.embeddingText }));
  }

  public setSectionEmbedding(sectionId: string, vector: Float32Array): void {
    this.embeddings.set(sectionId, vector);
  }

  public hasNeuralEmbeddings(): boolean {
    return this.embeddings.size === this.docs.length && this.docs.length > 0;
  }

  public search(
    query: string,
    categoryFilter: TopicCategoryId = 'all',
    queryEmbedding?: Float32Array | null,
    topK = 3
  ): Array<{
    section: PolicySection;
    score: number;
    lexicalScore: number;
    semanticScore: number | null;
  }> {
    const baseTokens = tokenize(query);
    const expandedWeights = new Map<string, number>();
    const queryCanonicalCodes = new Set(extractCanonicalDocumentCodes(query));

    for (const t of baseTokens) {
      expandedWeights.set(t, Math.max(expandedWeights.get(t) ?? 0, 1.0));
      const syns = SYNONYM_MAP.get(t);
      if (syns) {
        for (const s of syns) {
          const normS = normalizeToken(s);
          if (!expandedWeights.has(normS)) {
            expandedWeights.set(normS, 0.5);
          }
        }
      }
    }

    const N = this.docs.length;
    const k1 = 1.5;
    const b = 0.75;

    const candidates = this.docs.filter(
      (d) => categoryFilter === 'all' || d.section.category === categoryFilter
    );

    const scored = candidates.map((doc) => {
      let bm25 = 0;
      for (const [term, qWeight] of expandedWeights.entries()) {
        const tf = doc.termFreq.get(term) ?? 0;
        if (tf === 0) continue;
        const df = this.docFreq.get(term) ?? 0;
        const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
        const denom = tf + k1 * (1 - b + b * (doc.docLen / this.avgDocLen));
        bm25 += qWeight * idf * ((tf * (k1 + 1)) / denom);
      }

      // Exact document code match bonus (e.g., querying "POL-2026-01" or "EMG-2026-01")
      let canonicalMatchCount = 0;
      if (queryCanonicalCodes.size > 0) {
        for (const qCode of queryCanonicalCodes) {
          if (doc.canonicalCodeTokens.has(qCode)) {
            canonicalMatchCount += 1;
            bm25 += 8.0;
          }
        }
      }

      // Dedicated section-title focus bonus
      let titleHits = 0;
      for (const t of baseTokens) {
        if (t.length >= 3 && !t.startsWith('doccode_') && doc.titleTokens.has(t)) {
          titleHits += 1;
        }
      }
      if (titleHits >= 2) {
        bm25 += Math.min(titleHits, 4) * 2.2;
      }

      // Recency & superseding-policy authority tie-breakers when lexical match is already strong
      const isSuperseding = (doc.section.supersedes?.length ?? 0) > 0;
      if (bm25 > 3.5 && doc.section.effectiveDate >= '2025-01-01') {
        bm25 *= doc.section.effectiveDate >= '2026-01-01' ? 1.1 : 1.04;
      }
      if (bm25 > 3.5 && isSuperseding) {
        bm25 *= 1.15;
      }

      let cosine: number | null = null;
      if (queryEmbedding) {
        const docVec = this.embeddings.get(doc.section.id);
        if (docVec && docVec.length === queryEmbedding.length) {
          let dot = 0;
          let normA = 0;
          let normB = 0;
          for (let i = 0; i < queryEmbedding.length; i++) {
            dot += queryEmbedding[i] * docVec[i];
            normA += queryEmbedding[i] * queryEmbedding[i];
            normB += docVec[i] * docVec[i];
          }
          cosine = dot / (Math.sqrt(normA) * Math.sqrt(normB) + 1e-8);
        }
      }

      return {
        section: doc.section,
        lexicalScore: bm25,
        semanticScore: cosine,
        score: bm25,
        canonicalMatchCount,
        isSuperseding,
      };
    });

    if (queryEmbedding && scored.some((s) => s.semanticScore !== null)) {
      const byLex = [...scored].sort((a, b) => b.lexicalScore - a.lexicalScore);
      const bySem = [...scored].sort((a, b) => (b.semanticScore ?? -1) - (a.semanticScore ?? -1));

      const lexRank = new Map<string, number>();
      const semRank = new Map<string, number>();
      byLex.forEach((item, idx) => lexRank.set(item.section.id, idx + 1));
      bySem.forEach((item, idx) => semRank.set(item.section.id, idx + 1));

      const maxLex = Math.max(1e-5, byLex[0]?.lexicalScore ?? 1);
      for (const item of scored) {
        const rLex = lexRank.get(item.section.id) ?? 50;
        const rSem = semRank.get(item.section.id) ?? 50;
        const rrf = 1 / (20 + rLex) + 1.15 / (20 + rSem);
        const normLex = item.lexicalScore / maxLex;
        const normSem = Math.max(0, item.semanticScore ?? 0);
        // Preserve explicit document code citations and superseding amendments above semantic drift
        const canonicalBonus = item.canonicalMatchCount * 5.0;
        const supersedingBonus = item.isSuperseding && item.lexicalScore > 3.5 ? 0.6 : 0;
        item.score = Number(
          (
            (rrf * 10 + normLex * 0.55 + normSem * 0.65) * 10 +
            canonicalBonus +
            supersedingBonus
          ).toFixed(3)
        );
      }
    } else {
      for (const item of scored) {
        item.score = Number(item.lexicalScore.toFixed(3));
      }
    }

    scored.sort((a, b) => b.score - a.score);

    // Cross-category safety net when active category filter has no strong hit
    if (categoryFilter !== 'all') {
      const allRanked = this.search(query, 'all', queryEmbedding, topK);
      const bestFilteredLex = scored[0]?.lexicalScore ?? 0;
      const bestAllLex = allRanked[0]?.lexicalScore ?? 0;
      if (
        allRanked.length > 0 &&
        allRanked[0].section.category !== categoryFilter &&
        bestAllLex > Math.max(4.0, bestFilteredLex * 2.2)
      ) {
        return allRanked;
      }
    }

    return scored.slice(0, topK);
  }
}

export function synthesizeGroundedResponse(params: {
  query: string;
  ranked: Array<{
    section: PolicySection;
    score: number;
    lexicalScore: number;
    semanticScore: number | null;
  }>;
  categories?: TopicCategory[];
  totalPacks?: number;
  latencyMs: number;
  offlineMode: boolean;
  opfsShardsMounted: number;
  opfsFastPackMounted: boolean;
}): {
  answerMarkdown: string;
  citations: CitationRef[];
  followUpPrompts: string[];
  detectedLanguage: DetectedLanguageLabel;
  topScore: number;
} {
  const {
    query,
    ranked,
    categories = DEFAULT_TOPIC_CATEGORIES,
    totalPacks = Math.max(1, categories.length),
    offlineMode,
    opfsShardsMounted,
  } = params;
  const detectedLanguage = detectUserLanguage(query);

  if (ranked.length === 0 || ranked[0].score <= 0.05) {
    const topicNames = categories.map((c) => `**${c.label}**`).join(', ');
    return {
      answerMarkdown: `### No Direct Match Under Current Category Filter\n\nTry switching the filter to **"All Topics"** or ask about ${topicNames || 'your organization policies'}.`,
      citations: [],
      followUpPrompts: getDefaultFollowUpPrompts('all', categories),
      detectedLanguage,
      topScore: 0,
    };
  }

  const topScore = ranked[0].score;
  const primary = ranked[0].section;
  const activeMatches = ranked.filter(
    (r, idx) => idx === 0 || (idx < 3 && r.score >= topScore * 0.45)
  );
  const activeSections = activeMatches.map((m) => m.section);

  const lines: string[] = [];
  lines.push(`### ${primary.sectionTitle}`);
  lines.push(`**${primary.documentCode}** (${primary.sectionCode}) — ${primary.summary}`);
  lines.push('');

  lines.push('#### Controlling Policy Rules & Citations');
  for (const sec of activeSections.slice(0, 2)) {
    for (const rule of sec.keyRules.slice(0, 3)) {
      lines.push(`- **[${sec.documentCode}]** ${rule}`);
    }
  }
  lines.push('');

  lines.push('#### Frontline Action Checklist');
  const checklistItems: string[] = [];
  for (const sec of activeSections.slice(0, 2)) {
    for (const step of sec.fieldChecklist.slice(0, 3)) {
      if (checklistItems.length < 5) checklistItems.push(step);
    }
  }
  checklistItems.forEach((item, i) => {
    lines.push(`${i + 1}. ${item}`);
  });
  lines.push('');

  const cautions: string[] = [];
  for (const sec of activeSections.slice(0, 2)) {
    if (sec.exceptionsAndEdgeCases[0]) {
      cautions.push(
        `**[${sec.documentCode} · ${sec.sectionCode}]** ${sec.exceptionsAndEdgeCases[0]}`
      );
    }
  }
  if (cautions.length > 0) {
    lines.push('#### Audit Safeguards & Edge Cases');
    for (const c of cautions) {
      lines.push(`- ${c}`);
    }
  }

  if (opfsShardsMounted > 0) {
    lines.push('');
    lines.push(
      `> **Offline Knowledge Packs Active:** Checked against **${opfsShardsMounted}/${totalPacks} saved offline topic packs**${offlineMode ? ' directly on this device (no internet needed)' : ''}.`
    );
  }

  const citations: CitationRef[] = activeMatches.map((m) => ({
    sectionId: m.section.id,
    category: m.section.category,
    categoryLabel: m.section.categoryLabel,
    documentCode: m.section.documentCode,
    sectionCode: m.section.sectionCode,
    sectionTitle: m.section.sectionTitle,
    effectiveDate: m.section.effectiveDate,
    policyStatus: m.section.policyStatus ?? 'active',
    verbatimClause: m.section.verbatimClauses?.[0] || m.section.keyRules[0] || m.section.summary,
    score: m.score,
    lexicalScore: Number(m.lexicalScore.toFixed(2)),
    semanticScore: m.semanticScore !== null ? Number(m.semanticScore.toFixed(3)) : null,
    excerpt: m.section.summary,
  }));

  return {
    answerMarkdown: lines.join('\n'),
    citations,
    followUpPrompts: getDefaultFollowUpPrompts(primary.category, categories),
    detectedLanguage,
    topScore,
  };
}

/**
 * Expands short or pronoun-heavy multi-turn follow-up questions with recent document codes
 * and topic context so Hybrid RAG continues retrieving the right policy across turns.
 */
export function expandContextualQuery(
  query: string,
  chatHistory: ChatTurnHistoryItem[],
  scope?: DomainScopeContext
): string {
  if (!chatHistory || chatHistory.length === 0) {
    return query;
  }

  if (
    isPureConversationalOrMath(query, scope) ||
    isWarmSmalltalkQuery(query, scope) ||
    isExplicitOffTopicQuery(query, scope)
  ) {
    return query;
  }

  const tokens = tokenize(query);
  const lower = query.toLowerCase();
  const hasExplicitCode = extractCanonicalDocumentCodes(query).length > 0;

  const hasFollowUpConnector =
    /\b(what if|how about|and if|instead|that|this|those|it|its|their|they|them|also|emergency|exception|kalau|kalo|terus|bagaimana|y si|et si|was wenn|paano kung)\b/i.test(
      lower
    );
  const hasThresholdOrTimeCue =
    /\b(days?|hours?|months?|years?|limit|cap|percent|%|usd|eur|amount|deadline|waiver|approval|report|offset|retention)\b/i.test(
      lower
    ) || /[$€£]\s*\d|\b\d{1,6}\b/.test(lower);

  const looksLikeFollowUp =
    !hasExplicitCode &&
    tokens.length <= 14 &&
    (hasFollowUpConnector || hasThresholdOrTimeCue);

  if (!looksLikeFollowUp) {
    return query;
  }

  let lastUserTurn = '';
  const docCodeSet = new Set<string>();
  for (let i = chatHistory.length - 1; i >= 0; i -= 1) {
    const content = chatHistory[i].content.trim();
    if (!content) continue;
    const rawMatches = content.match(/\b[A-Z]{2,6}[-/\s]?\d{2,4}(?:[-./]\d{1,4})?\b/g);
    if (rawMatches) {
      for (const m of rawMatches) docCodeSet.add(m.trim());
    }
    if (!lastUserTurn && chatHistory[i].role === 'user' && !isPureConversationalOrMath(content, scope)) {
      lastUserTurn = content;
    }
  }

  const genericFollowUpWords = new Set([
    'if', 'is', 'it', 'its', 'be', 'amount', 'instead', 'how', 'much', 'what', 'about', 'also',
  ]);
  const specificTopicTokens = tokens.filter(
    (t) => !/^\d+$/.test(t) && !genericFollowUpWords.has(t)
  );

  const codeCue = Array.from(docCodeSet).slice(0, 2).join(' ');

  if (specificTopicTokens.length >= 2 && codeCue) {
    return `${codeCue} — Follow-up: ${query}`;
  }

  const prefix = [codeCue, lastUserTurn].filter(Boolean).join(' ');
  if (!prefix) {
    return query;
  }

  return `${prefix} — Follow-up: ${query}`;
}

export function extractRagMetadata(params: {
  query: string;
  expandedQuery: string;
  ranked: Array<{
    section: PolicySection;
    score: number;
    lexicalScore: number;
    semanticScore: number | null;
  }>;
  settings: AssistantSettings;
  chatHistory?: ChatTurnHistoryItem[];
  scope?: DomainScopeContext;
}): {
  intentTier: IntentTier;
  isPolicyRelevant: boolean;
  citations: CitationRef[];
  followUpPrompts: string[];
  detectedLanguage: DetectedLanguageLabel;
  topScore: number;
  ragContextBlock: string;
} {
  const { query, ranked, settings, chatHistory = [], scope } = params;
  const categories = scope?.categories ?? DEFAULT_TOPIC_CATEGORIES;
  const detectedLanguage = resolveTargetLanguage(settings.languageMode, query, chatHistory);

  const topLex = ranked[0]?.lexicalScore ?? 0;
  const topSem = ranked[0]?.semanticScore ?? null;
  const topScore = ranked[0]?.score ?? 0;

  const intentTier = classifyQueryIntent({
    query,
    chatHistory,
    topLexicalScore: topLex,
    topSemanticScore: topSem,
    groundingMode: settings.groundingMode,
    scope,
  });

  const isPureChatOrMath = isPureConversationalOrMath(query, scope);

  const isPolicyRelevant =
    intentTier === 'in-scope' &&
    settings.groundingMode !== 'conversational' &&
    !isPureChatOrMath &&
    ranked.length > 0 &&
    (topLex >= 1.5 || (topSem !== null && topSem >= 0.42));

  if (!isPolicyRelevant) {
    return {
      intentTier,
      isPolicyRelevant: false,
      citations: [],
      followUpPrompts: getDefaultFollowUpPrompts('all', categories, scope?.sections),
      detectedLanguage,
      topScore,
      ragContextBlock: '',
    };
  }

  const activeMatches = ranked.filter(
    (r, idx) => idx === 0 || (idx === 1 && r.lexicalScore >= topLex * 0.52)
  );
  const activeSections = activeMatches.map((m) => m.section);

  const contextParts: string[] = [];
  for (const sec of activeSections) {
    const primaryVerbatim = sec.verbatimClauses?.[0];
    const ruleLines = (sec.keyRules || [])
      .slice(0, settings.responseLength === 'detailed' ? 5 : 4)
      .map((r) => `- ${r}`);
    const edgeLines = (sec.exceptionsAndEdgeCases || [])
      .slice(0, 2)
      .map((e) => `- Edge Case: ${e}`);
    contextParts.push(
      [
        `Authority: ${sec.documentCode} (${sec.sectionCode}, Effective ${sec.effectiveDate}) — ${sec.sectionTitle}.`,
        `- Summary: ${sec.summary}`,
        ...(primaryVerbatim ? [`- Verbatim Official Policy Clause: "${primaryVerbatim}"`] : []),
        ...ruleLines,
        ...edgeLines,
      ].join('\n')
    );
  }

  const citations: CitationRef[] = settings.showCitations
    ? activeMatches.map((m) => ({
        sectionId: m.section.id,
        category: m.section.category,
        categoryLabel: m.section.categoryLabel,
        documentCode: m.section.documentCode,
        sectionCode: m.section.sectionCode,
        sectionTitle: m.section.sectionTitle,
        effectiveDate: m.section.effectiveDate,
        policyStatus: m.section.policyStatus ?? 'active',
        verbatimClause: m.section.verbatimClauses?.[0] || m.section.keyRules[0] || m.section.summary,
        score: m.score,
        lexicalScore: Number(m.lexicalScore.toFixed(2)),
        semanticScore: m.semanticScore !== null ? Number(m.semanticScore.toFixed(3)) : null,
        excerpt: m.section.summary,
      }))
    : [];

  return {
    intentTier,
    isPolicyRelevant: true,
    citations,
    followUpPrompts: getDefaultFollowUpPrompts(activeSections[0].category, categories, scope?.sections),
    detectedLanguage,
    topScore,
    ragContextBlock: contextParts.join('\n\n'),
  };
}

/**
 * Builds a strictly alternating message array compatible with Google Gemma 3's Jinja chat template:
 * [system, user, assistant, user, assistant, ..., user]
 */
export function buildGemmaChatMessages(params: {
  query: string;
  chatHistory: ChatTurnHistoryItem[];
  settings: AssistantSettings;
  isPolicyRelevant: boolean;
  ragContextBlock: string;
  opfsShardsMounted: number;
  intentTier?: IntentTier;
  scope?: DomainScopeContext;
}): Array<{ role: 'system' | 'user' | 'assistant'; content: string }> {
  const {
    query,
    chatHistory,
    settings,
    isPolicyRelevant,
    ragContextBlock,
    opfsShardsMounted,
    intentTier,
    scope,
  } = params;
  void opfsShardsMounted;

  const appName = scope?.appName?.trim() || 'OffgridPWA';
  const orgName = scope?.organizationName?.trim() || 'your organization';
  const topicsSummary = formatScopeTopicsSummary(scope);

  const resolvedIntent: IntentTier =
    intentTier ??
    (isPolicyRelevant
      ? 'in-scope'
      : classifyQueryIntent({
          query,
          chatHistory,
          topLexicalScore: 0,
          topSemanticScore: null,
          groundingMode: settings.groundingMode,
          scope,
        }));

  const targetLanguage = resolveTargetLanguage(settings.languageMode, query, chatHistory);

  const ctxSuffix = settings.customContextNote.trim()
    ? ` (${settings.customContextNote.trim()})`
    : '';

  const systemContent =
    resolvedIntent === 'out-of-scope' && scope?.guardrailMode !== 'open'
      ? `You are ${appName} for ${orgName}${ctxSuffix}. Reply warmly in ${targetLanguage} in 2 short sentences: briefly acknowledge the user's topic without giving recipes, code, or trivia answers, and explain that your focus is official policies and procedures (${topicsSummary}).`
      : `You are ${appName}, an offline-ready policy and field operations assistant for ${orgName}${ctxSuffix}. Preserve exact numbers, deadlines, approval limits, and document codes verbatim. Reply clearly and concisely in ${targetLanguage}.`;

  const filteredHistory: ChatTurnHistoryItem[] = [];
  for (let i = 0; i < chatHistory.length; i += 1) {
    const cur = chatHistory[i];
    if (cur.role === 'user' && isExplicitOffTopicQuery(cur.content, scope)) {
      if (chatHistory[i + 1]?.role === 'assistant') {
        i += 1;
      }
      continue;
    }
    filteredHistory.push(cur);
  }

  const normalizedPairs: ChatTurnHistoryItem[] = [];
  for (const item of filteredHistory.slice(-4)) {
    const text = item.content.trim();
    if (!text) continue;
    const compact = text.length > 260 ? text.slice(0, 260) + '...' : text;
    if (normalizedPairs.length === 0) {
      if (item.role === 'user') {
        normalizedPairs.push({ role: 'user', content: compact });
      }
    } else {
      const prev = normalizedPairs[normalizedPairs.length - 1];
      if (prev.role === item.role) {
        prev.content = `${prev.content}\n${compact}`;
      } else {
        normalizedPairs.push({ role: item.role, content: compact });
      }
    }
  }
  if (normalizedPairs.length > 0 && normalizedPairs[normalizedPairs.length - 1].role === 'user') {
    normalizedPairs.pop();
  }

  let finalUserContent = query.trim();
  if (isPolicyRelevant && ragContextBlock) {
    // Keep local 1B context compact (~1800 chars) so WASM SIMD prefill stays responsive
    const clippedContext =
      ragContextBlock.length > 1800 ? `${ragContextBlock.slice(0, 1800)}...` : ragContextBlock;
    const cleanContext =
      settings.responseLength === 'detailed'
        ? clippedContext
        : clippedContext.replace(/^Authority:\s*/gm, ' Policy: ');
    const hint =
      settings.responseLength === 'detailed'
        ? `(Use the Active Official Policy Facts above preserving exact figures, deadlines, and document codes verbatim to answer in ${targetLanguage} with a direct ruling and concise bullets.)`
        : `(Use the Active Official Policy Facts above preserving exact figures and document codes verbatim to answer directly in 1–2 short sentences in ${targetLanguage}.)`;
    finalUserContent = `Active Official Policy Facts:\n${cleanContext}\n${hint}\n\nQuestion: ${query.trim()}`;
  } else if (resolvedIntent === 'out-of-scope' && scope?.guardrailMode !== 'open') {
    finalUserContent = `[This message is outside ${appName}'s policy scope. Reply warmly in ${targetLanguage} in 2 short sentences: (1) acknowledge the user's topic naturally WITHOUT giving any recipe, code, or general answer, and (2) explain politely that as ${appName} you focus on ${orgName}'s official policies (${topicsSummary}).]\n\nMessage: ${query.trim()}`;
  } else if (settings.groundingMode === 'strict-sop' && !isPolicyRelevant) {
    finalUserContent = `(Strict Policy Mode is active; reply warmly in 1 short sentence in ${targetLanguage} and offer help with ${orgName}'s official policies.)\n\n${query.trim()}`;
  }

  return [
    { role: 'system', content: systemContent },
    ...(resolvedIntent === 'out-of-scope' ? [] : normalizedPairs),
    { role: 'user', content: finalUserContent },
  ];
}
