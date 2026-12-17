import { DEFAULT_STARTER_PROMPTS } from '../data/starterPrompts';
import { isValidCategoryFilter } from '../data/knowledgePack';
import type { BrandingConfig, StarterPromptItem, ThemeMode } from '../types';

export const BRANDING_STORAGE_KEY = 'offgridpwa_branding_v1';
export const BRAND_TOKENS_STORAGE_KEY = 'offgridpwa_brand_tokens_v1';
export const THEME_PREFERENCE_KEY = 'offgridpwa_theme_v1';
export const MAX_LOGO_BYTES = 256 * 1024; // 256 KB

export interface BrandColorSwatch {
  id: string;
  name: string;
  hex: string;
  description: string;
}

export const BRAND_COLOR_SWATCHES: BrandColorSwatch[] = [
  { id: 'civic-navy', name: 'Civic Navy', hex: '#173B75', description: 'Institutional trust' },
  { id: 'deep-emerald', name: 'Deep Emerald', hex: '#0F6B51', description: 'Health & field operations' },
  { id: 'royal-blue', name: 'Royal Blue', hex: '#1D4ED8', description: 'Digital public service' },
  { id: 'burgundy-slate', name: 'Burgundy Slate', hex: '#881337', description: 'Executive & legal' },
  { id: 'ocean-teal', name: 'Ocean Teal', hex: '#0F5E72', description: 'Maritime & logistics' },
];

export function createDefaultStarterPrompts(): StarterPromptItem[] {
  return DEFAULT_STARTER_PROMPTS.slice(0, 4).map((item) => ({
    id: item.id,
    category: item.category,
    badge: item.badge,
    title: item.title,
    language: item.language,
    prompt: item.prompt,
  }));
}

export const DEFAULT_BRAND_APP_NAME = 'OffgridPWA';
export const DEFAULT_BRAND_ORG_NAME = 'Your Organization';
export const DEFAULT_WELCOME_HEADLINE = 'How can I help your team today?';
export const DEFAULT_WELCOME_SUBTITLE =
  "Ask about your organization's official policies and field procedures — works without internet once saved to your device.";

export function createDefaultBrandingConfig(): BrandingConfig {
  return {
    appName: DEFAULT_BRAND_APP_NAME,
    organizationName: DEFAULT_BRAND_ORG_NAME,
    welcomeHeadline: DEFAULT_WELCOME_HEADLINE,
    welcomeSubtitle: DEFAULT_WELCOME_SUBTITLE,
    primaryColor: '#173B75',
    defaultTheme: 'light',
    logoDataUrl: null,
    broadcastBanner: '',
    footerDisclaimer:
      'Always verify critical operational decisions against your latest official policy directives.',
    starterPrompts: createDefaultStarterPrompts(),
    revision: 1,
    updatedAt: new Date().toISOString(),
  };
}

export function normalizeHexColor(raw: unknown, fallback = '#173B75'): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  const shortMatch = /^#([0-9a-fA-F]{3})$/.exec(trimmed);
  if (shortMatch) {
    const [r, g, b] = shortMatch[1].split('');
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  const fullMatch = /^#([0-9a-fA-F]{6})$/.exec(trimmed);
  if (fullMatch) {
    return `#${fullMatch[1].toUpperCase()}`;
  }
  return fallback;
}

export function hexToRgb(hex: string): [number, number, number] {
  const norm = normalizeHexColor(hex);
  const num = parseInt(norm.slice(1), 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

export function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return (
    '#' +
    [clamp(r), clamp(g), clamp(b)]
      .map((c) => c.toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  );
}

export function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;

  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case rn:
        h = (gn - bn) / d + (gn < bn ? 6 : 0);
        break;
      case gn:
        h = (bn - rn) / d + 2;
        break;
      default:
        h = (rn - gn) / d + 4;
        break;
    }
    h *= 60;
  }
  return [Math.round(h), Math.round(s * 100), Math.round(l * 100)];
}

export function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const sn = Math.max(0, Math.min(100, s)) / 100;
  const ln = Math.max(0, Math.min(100, l)) / 100;
  const c = (1 - Math.abs(2 * ln - 1)) * sn;
  const hh = (((h % 360) + 360) % 360) / 60;
  const x = c * (1 - Math.abs((hh % 2) - 1));
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;

  if (hh < 1) [r1, g1, b1] = [c, x, 0];
  else if (hh < 2) [r1, g1, b1] = [x, c, 0];
  else if (hh < 3) [r1, g1, b1] = [0, c, x];
  else if (hh < 4) [r1, g1, b1] = [0, x, c];
  else if (hh < 5) [r1, g1, b1] = [x, 0, c];
  else [r1, g1, b1] = [c, 0, x];

  const m = ln - c / 2;
  return [
    Math.round((r1 + m) * 255),
    Math.round((g1 + m) * 255),
    Math.round((b1 + m) * 255),
  ];
}

export function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const srgb = v / 255;
    return srgb <= 0.03928 ? srgb / 12.92 : Math.pow((srgb + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(hexA: string, hexB: string): number {
  const lumA = relativeLuminance(hexA);
  const lumB = relativeLuminance(hexB);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Picks `#FFFFFF` or `#0F172A` to maximize WCAG AA contrast on a given fill color.
 */
export function accessibleOnColor(bgHex: string): '#FFFFFF' | '#0F172A' {
  const whiteRatio = contrastRatio(bgHex, '#FFFFFF');
  const darkRatio = contrastRatio(bgHex, '#0F172A');
  return whiteRatio >= darkRatio ? '#FFFFFF' : '#0F172A';
}

/**
 * Adjusts lightness of a hue until it hits at least `minRatio` against `surfaceHex`.
 */
function ensureContrastAgainstSurface(
  h: number,
  s: number,
  initialL: number,
  surfaceHex: string,
  direction: 'darker' | 'lighter',
  minRatio = 4.6
): string {
  let l = initialL;
  let candidate = rgbToHex(...hslToRgb(h, s, l));
  for (let step = 0; step < 65; step += 1) {
    if (contrastRatio(candidate, surfaceHex) >= minRatio) {
      return candidate;
    }
    l = direction === 'darker' ? Math.max(12, l - 1.5) : Math.min(86, l + 1.5);
    candidate = rgbToHex(...hslToRgb(h, s, l));
  }
  return candidate;
}

export interface DerivedBrandTokens {
  mode: 'light' | 'dark';
  primary: string;
  onPrimary: '#FFFFFF' | '#0F172A';
  hover: string;
  softBg: string;
  softInk: string;
  border: string;
  ring: string;
  primaryButtonContrast: number;
  softTextContrast: number;
}

export function deriveBrandTokens(
  rawHex: string,
  mode: 'light' | 'dark'
): DerivedBrandTokens {
  const baseHex = normalizeHexColor(rawHex);
  const [r, g, b] = hexToRgb(baseHex);
  const [h, s, l] = rgbToHsl(r, g, b);

  if (mode === 'light') {
    // Preserve exact brand hex when it already satisfies >= 4.7:1 WCAG AA contrast on white (#FFFFFF)
    const primary =
      contrastRatio(baseHex, '#FFFFFF') >= 4.7
        ? baseHex
        : ensureContrastAgainstSurface(
            h,
            Math.min(88, Math.max(24, s)),
            Math.min(l, 48),
            '#FFFFFF',
            'darker',
            4.7
          );
    const onPrimary = accessibleOnColor(primary);
    const [, ps, pl] = rgbToHsl(...hexToRgb(primary));
    const hover = rgbToHex(...hslToRgb(h, Math.min(92, ps + 4), Math.max(14, pl - 6)));
    const softSolid = rgbToHex(...hslToRgb(h, Math.min(72, Math.max(32, ps)), 94));
    const softInk = ensureContrastAgainstSurface(h, Math.min(84, Math.max(26, ps)), Math.min(pl, 40), softSolid, 'darker', 5.2);
    const border = rgbToHex(...hslToRgb(h, Math.min(58, Math.max(24, ps)), 82));
    const ring = `rgba(${hexToRgb(primary).join(', ')}, 0.24)`;

    return {
      mode,
      primary,
      onPrimary,
      hover,
      softBg: softSolid,
      softInk,
      border,
      ring,
      primaryButtonContrast: Number(contrastRatio(primary, onPrimary).toFixed(2)),
      softTextContrast: Number(contrastRatio(softInk, softSolid).toFixed(2)),
    };
  }

  // Dark mode: lift primary tint so interactive accents pop clearly against #1A1E28 stage
  const darkSurface = '#1A1E28';
  const darkPrimary = ensureContrastAgainstSurface(
    h,
    Math.min(86, Math.max(38, s + 8)),
    Math.max(58, Math.min(74, l + 24)),
    darkSurface,
    'lighter',
    5.2
  );
  const onPrimary = accessibleOnColor(darkPrimary);
  const [, dps, dpl] = rgbToHsl(...hexToRgb(darkPrimary));
  const hover = rgbToHex(...hslToRgb(h, Math.min(90, dps + 4), Math.min(84, dpl + 6)));
  const softSolid = rgbToHex(...hslToRgb(h, Math.min(48, Math.max(22, dps - 10)), 22));
  const softInk = ensureContrastAgainstSurface(
    h,
    Math.min(86, Math.max(36, dps)),
    Math.max(72, dpl + 8),
    softSolid,
    'lighter',
    5.4
  );
  const border = rgbToHex(...hslToRgb(h, Math.min(52, Math.max(24, dps - 8)), 34));
  const ring = `rgba(${hexToRgb(darkPrimary).join(', ')}, 0.34)`;

  return {
    mode,
    primary: darkPrimary,
    onPrimary,
    hover,
    softBg: softSolid,
    softInk,
    border,
    ring,
    primaryButtonContrast: Number(contrastRatio(darkPrimary, onPrimary).toFixed(2)),
    softTextContrast: Number(contrastRatio(softInk, softSolid).toFixed(2)),
  };
}

function logoValidationError(message: string): Error {
  return Object.assign(new Error(message), { statusCode: 400 });
}

function decodeBase64ToBytes(b64: string): Uint8Array | null {
  try {
    if (typeof Buffer !== 'undefined') {
      return new Uint8Array(Buffer.from(b64, 'base64'));
    }
    if (typeof atob === 'function') {
      const bin = atob(b64);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) {
        out[i] = bin.charCodeAt(i);
      }
      return out;
    }
  } catch {
    return null;
  }
  return null;
}

function hasValidPngMagic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  );
}

function hasValidWebpMagic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && // R
    bytes[1] === 0x49 && // I
    bytes[2] === 0x46 && // F
    bytes[3] === 0x46 && // F
    bytes[8] === 0x57 && // W
    bytes[9] === 0x45 && // E
    bytes[10] === 0x42 && // B
    bytes[11] === 0x50 // P
  );
}

/**
 * Strictly validates and sanitizes uploaded SVG/PNG/WebP logo data URLs (<= 256 KB).
 * PNG and WebP bytes are magic-byte verified; SVG markup passes through a strict allowlist sanitizer.
 */
export function validateAndSanitizeLogoDataUrl(raw: unknown): string | null {
  if (raw === null || raw === '') return null;
  if (typeof raw !== 'string') {
    throw logoValidationError('Logo must be a valid image data URL');
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const byteEstimate = Math.ceil((trimmed.length * 3) / 4);
  if (byteEstimate > MAX_LOGO_BYTES * 1.45) {
    throw logoValidationError('Logo file exceeds the 256 KB maximum size limit.');
  }

  const rasterMatch = /^data:image\/(png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(trimmed);
  if (rasterMatch) {
    const kind = rasterMatch[1];
    const b64 = rasterMatch[2] || '';
    const bytes = decodeBase64ToBytes(b64);
    if (!bytes || bytes.byteLength === 0) {
      throw logoValidationError('Invalid base64 image payload.');
    }
    if (bytes.byteLength > MAX_LOGO_BYTES) {
      throw logoValidationError('PNG/WebP logo exceeds 256 KB.');
    }
    if (kind === 'png' && !hasValidPngMagic(bytes)) {
      throw logoValidationError('Uploaded PNG logo failed magic-byte verification.');
    }
    if (kind === 'webp' && !hasValidWebpMagic(bytes)) {
      throw logoValidationError('Uploaded WebP logo failed magic-byte verification.');
    }
    return trimmed;
  }

  const svgBase64Match = /^data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)$/.exec(trimmed);
  const svgUtf8Match = /^data:image\/svg\+xml(?:;charset=utf-8)?,(.*)$/i.exec(trimmed);
  if (svgBase64Match || svgUtf8Match) {
    let svgText = '';
    if (svgBase64Match) {
      const b64 = svgBase64Match[1];
      if (typeof Buffer !== 'undefined') {
        svgText = Buffer.from(b64, 'base64').toString('utf8');
      } else if (typeof atob === 'function') {
        svgText = atob(b64);
      }
    } else if (svgUtf8Match) {
      try {
        svgText = decodeURIComponent(svgUtf8Match[1]);
      } catch {
        svgText = svgUtf8Match[1];
      }
    }

    if (svgText.length > MAX_LOGO_BYTES) {
      throw logoValidationError('SVG logo exceeds 256 KB.');
    }
    const sanitized = sanitizeSvgMarkup(svgText);
    if (!sanitized) {
      throw logoValidationError('Invalid SVG logo markup.');
    }
    if (typeof Buffer !== 'undefined') {
      return `data:image/svg+xml;base64,${Buffer.from(sanitized, 'utf8').toString('base64')}`;
    }
    const utf8Bytes = new TextEncoder().encode(sanitized);
    let bin = '';
    for (let i = 0; i < utf8Bytes.length; i += 1) {
      bin += String.fromCharCode(utf8Bytes[i]);
    }
    return `data:image/svg+xml;base64,${btoa(bin)}`;
  }

  throw logoValidationError(
    'Unsupported logo format. Please upload an SVG, PNG, or WebP file (<= 256 KB).'
  );
}

const ALLOWED_SVG_TAGS = new Set([
  'svg',
  'g',
  'defs',
  'title',
  'desc',
  'path',
  'circle',
  'ellipse',
  'rect',
  'line',
  'polyline',
  'polygon',
  'lineargradient',
  'radialgradient',
  'stop',
  'clippath',
  'mask',
  'symbol',
  'text',
  'tspan',
]);

const CANONICAL_SVG_TAG_CASE: Record<string, string> = {
  lineargradient: 'linearGradient',
  radialgradient: 'radialGradient',
  clippath: 'clipPath',
};

const ALLOWED_SVG_ATTRS = new Set([
  'xmlns',
  'viewbox',
  'width',
  'height',
  'x',
  'y',
  'x1',
  'y1',
  'x2',
  'y2',
  'cx',
  'cy',
  'r',
  'rx',
  'ry',
  'fx',
  'fy',
  'd',
  'points',
  'fill',
  'fill-opacity',
  'fill-rule',
  'stroke',
  'stroke-width',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-miterlimit',
  'stroke-dasharray',
  'stroke-dashoffset',
  'stroke-opacity',
  'opacity',
  'transform',
  'id',
  'offset',
  'stop-color',
  'stop-opacity',
  'gradientunits',
  'gradienttransform',
  'spreadmethod',
  'clip-path',
  'clip-rule',
  'mask',
  'preserveaspectratio',
  'role',
  'aria-label',
  'aria-hidden',
  'focusable',
  'font-family',
  'font-size',
  'font-weight',
  'text-anchor',
  'dominant-baseline',
  'dx',
  'dy',
  'letter-spacing',
]);

const CANONICAL_SVG_ATTR_CASE: Record<string, string> = {
  viewbox: 'viewBox',
  gradientunits: 'gradientUnits',
  gradienttransform: 'gradientTransform',
  spreadmethod: 'spreadMethod',
  preserveaspectratio: 'preserveAspectRatio',
};

const FORBIDDEN_CONTAINER_RE =
  /<(script|style|foreignobject|iframe|object|embed|animate|set|animatetransform|animatemotion|mpath|handler|audio|video|canvas|use|image|feimage)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;

function safeFromCodePoint(cp: number): string {
  if (!Number.isInteger(cp) || cp < 1 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
    return '';
  }
  return String.fromCodePoint(cp);
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&#x([0-9a-f]+);?/gi, (_, h) => safeFromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);?/g, (_, d) => safeFromCodePoint(parseInt(d, 10)))
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
}

function escapeXmlAttr(val: string): string {
  return val
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function isSafeSvgAttrValue(attrLower: string, rawVal: string): boolean {
  const decoded = decodeXmlEntities(rawVal).replace(/[\x00-\x1f\x7f]/g, '').trim();
  const compact = decoded.replace(/\s+/g, '').toLowerCase();
  if (
    compact.includes('javascript:') ||
    compact.includes('vbscript:') ||
    compact.includes('data:') ||
    compact.includes('expression(') ||
    compact.includes('@import')
  ) {
    return false;
  }
  if (attrLower === 'xmlns') {
    return decoded === 'http://www.w3.org/2000/svg';
  }
  if (attrLower === 'id') {
    return /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/.test(decoded);
  }
  if (/url\s*\(/i.test(decoded)) {
    // Allow ONLY local fragment references like url(#grad-1)
    return /^url\(\s*#[A-Za-z][A-Za-z0-9_.:-]{0,63}\s*\)$/.test(decoded);
  }
  return decoded.length <= 4096;
}

function sanitizeSvgAttributes(rawAttrChunk: string): string {
  const attrs: string[] = [];
  const attrRe =
    /([A-Za-z_][A-Za-z0-9_:-]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match: RegExpExecArray | null;
  while ((match = attrRe.exec(rawAttrChunk)) !== null) {
    const attrLower = match[1].toLowerCase();
    if (!ALLOWED_SVG_ATTRS.has(attrLower)) continue;
    const rawVal = match[2] ?? match[3] ?? match[4] ?? '';
    if (!isSafeSvgAttrValue(attrLower, rawVal)) continue;
    const canonicalName = CANONICAL_SVG_ATTR_CASE[attrLower] || attrLower;
    const decoded = decodeXmlEntities(rawVal).replace(/[\x00-\x1f\x7f]/g, '').trim();
    attrs.push(`${canonicalName}="${escapeXmlAttr(decoded)}"`);
  }
  return attrs.length > 0 ? ` ${attrs.join(' ')}` : '';
}

export function sanitizeSvgMarkup(svg: string): string | null {
  if (typeof svg !== 'string' || !svg.trim() || svg.includes('\0')) return null;
  // Reject XXE / DTD entity declarations and CDATA blocks outright
  if (/<!(?:ENTITY|ELEMENT|ATTLIST|NOTATION)\b/i.test(svg) || /<!\[CDATA\[/i.test(svg)) {
    return null;
  }

  let working = svg
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '');

  // Normalize slash-separated attribute obfuscations like <svg/onload=alert(1)>
  working = working.replace(/<([A-Za-z][A-Za-z0-9:-]*)\/(?=[A-Za-z_])/g, '<$1 ');

  // Strip dangerous containers iteratively so nested reconstruction (e.g. <scr<script></script>ipt>) fails
  for (let pass = 0; pass < 6; pass += 1) {
    const next = working.replace(FORBIDDEN_CONTAINER_RE, '');
    if (next === working) break;
    working = next;
  }

  // Reject unclosed script/style/foreignObject tags outright
  if (/<(?:script|style|foreignobject|iframe|object|embed)\b/i.test(working)) {
    return null;
  }

  // Strict allowlist tag reconstruction
  const outParts: string[] = [];
  let cursor = 0;
  let hasRootSvgOpen = false;
  let hasRootSvgClose = false;
  const tagRe = /<(\/?)([A-Za-z][A-Za-z0-9:-]*)(\s[\s\S]*?)?(\/?)>/g;
  let m: RegExpExecArray | null;

  while ((m = tagRe.exec(working)) !== null) {
    if (m.index > cursor) {
      const textSegment = working.slice(cursor, m.index).replace(/[<>]/g, '');
      outParts.push(textSegment);
    }
    cursor = tagRe.lastIndex;

    const isClose = m[1] === '/';
    const tagLower = m[2].toLowerCase();
    const rawAttrs = m[3] || '';
    const isSelfClosing = m[4] === '/';

    if (!ALLOWED_SVG_TAGS.has(tagLower)) {
      continue;
    }

    const canonicalTag = CANONICAL_SVG_TAG_CASE[tagLower] || tagLower;
    if (isClose) {
      if (tagLower === 'svg') hasRootSvgClose = true;
      outParts.push(`</${canonicalTag}>`);
    } else {
      if (tagLower === 'svg') hasRootSvgOpen = true;
      const safeAttrs = sanitizeSvgAttributes(rawAttrs);
      outParts.push(`<${canonicalTag}${safeAttrs}${isSelfClosing ? '/>' : '>'}`);
    }
  }

  if (cursor < working.length) {
    outParts.push(working.slice(cursor).replace(/[<>]/g, ''));
  }

  const cleaned = outParts.join('').trim();
  if (!hasRootSvgOpen || !hasRootSvgClose || !/^<svg\b[\s\S]*<\/svg>$/i.test(cleaned)) {
    return null;
  }
  return cleaned;
}

export function resolveEffectiveTheme(mode: ThemeMode): 'light' | 'dark' {
  if (mode === 'light' || mode === 'dark') return mode;
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return 'light';
}

export function loadSavedThemePreference(): ThemeMode | null {
  try {
    const raw = localStorage.getItem(THEME_PREFERENCE_KEY);
    if (raw === 'light' || raw === 'dark' || raw === 'system') return raw;
  } catch {
    // Ignore storage read failure
  }
  return null;
}

export function saveThemePreference(mode: ThemeMode): void {
  try {
    localStorage.setItem(THEME_PREFERENCE_KEY, mode);
  } catch {
    // Ignore
  }
}

export function loadCachedBranding(): BrandingConfig {
  try {
    const raw = localStorage.getItem(BRANDING_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<BrandingConfig>;
      if (parsed && typeof parsed.appName === 'string') {
        return {
          ...createDefaultBrandingConfig(),
          ...parsed,
          appName: parsed.appName.trim() || DEFAULT_BRAND_APP_NAME,
          welcomeSubtitle: parsed.welcomeSubtitle?.trim() || DEFAULT_WELCOME_SUBTITLE,
          primaryColor: normalizeHexColor(parsed.primaryColor),
          starterPrompts:
            Array.isArray(parsed.starterPrompts) &&
            parsed.starterPrompts.length > 0 &&
            parsed.starterPrompts.every((p) => isValidCategoryFilter(p?.category) && p.category !== 'all')
              ? parsed.starterPrompts.slice(0, 4)
              : createDefaultStarterPrompts(),
        };
      }
    }
  } catch {
    // Ignore
  }
  return createDefaultBrandingConfig();
}

export function saveCachedBranding(branding: BrandingConfig): void {
  try {
    localStorage.setItem(BRANDING_STORAGE_KEY, JSON.stringify(branding));
    const light = deriveBrandTokens(branding.primaryColor, 'light');
    const dark = deriveBrandTokens(branding.primaryColor, 'dark');
    localStorage.setItem(BRAND_TOKENS_STORAGE_KEY, JSON.stringify({ light, dark }));
  } catch {
    // Ignore
  }
}

let themeTransitionTimer: number | null = null;

/**
 * Applies theme mode + dynamic WCAG AA brand tokens onto `<html>`, syncs `<meta name="theme-color">`,
 * document title, and favicon without any layout flicker.
 */
export function applyBrandAndThemeToDocument(
  branding: BrandingConfig,
  themePreference: ThemeMode,
  animateTransition = false
): 'light' | 'dark' {
  const effectiveMode = resolveEffectiveTheme(themePreference);
  if (typeof document === 'undefined') return effectiveMode;

  const root = document.documentElement;
  if (animateTransition && typeof window !== 'undefined') {
    root.dataset.themeTransitioning = 'true';
    if (themeTransitionTimer !== null) window.clearTimeout(themeTransitionTimer);
    themeTransitionTimer = window.setTimeout(() => {
      delete root.dataset.themeTransitioning;
      themeTransitionTimer = null;
    }, 340);
  }

  root.dataset.theme = effectiveMode;
  root.classList.toggle('dark', effectiveMode === 'dark');

  const tokens = deriveBrandTokens(branding.primaryColor, effectiveMode);
  root.style.setProperty('--brand-primary', tokens.primary);
  root.style.setProperty('--brand-on-primary', tokens.onPrimary);
  root.style.setProperty('--brand-hover', tokens.hover);
  root.style.setProperty('--brand-soft', tokens.softBg);
  root.style.setProperty('--brand-soft-ink', tokens.softInk);
  root.style.setProperty('--brand-border', tokens.border);
  root.style.setProperty('--brand-ring', tokens.ring);

  // Sync <meta name="theme-color"> to match Layer 0 Outer Shell so PWA WCO titlebar blends seamlessly
  const shellColor = effectiveMode === 'dark' ? '#13161E' : '#EFF2F6';
  let metaTheme = document.querySelector('meta[name="theme-color"]') as HTMLMetaElement | null;
  if (!metaTheme) {
    metaTheme = document.createElement('meta');
    metaTheme.name = 'theme-color';
    document.head.appendChild(metaTheme);
  }
  if (metaTheme.content !== shellColor) {
    metaTheme.content = shellColor;
  }

  // Sync page title
  const nextTitle =
    branding.appName === DEFAULT_BRAND_APP_NAME &&
    branding.organizationName === DEFAULT_BRAND_ORG_NAME
      ? `${DEFAULT_BRAND_APP_NAME} | Offline Policy & Operations Assistant`
      : `${branding.appName} | ${branding.organizationName}`;
  if (document.title !== nextTitle) {
    document.title = nextTitle;
  }

  // Sync dynamic favicon
  const faviconHref = branding.logoDataUrl || '/icons/icon.svg';
  let iconLink = document.querySelector('link[rel="icon"]') as HTMLLinkElement | null;
  if (!iconLink) {
    iconLink = document.createElement('link');
    iconLink.rel = 'icon';
    document.head.appendChild(iconLink);
  }
  if (iconLink.getAttribute('href') !== faviconHref) {
    iconLink.setAttribute('href', faviconHref);
    iconLink.type = faviconHref.startsWith('data:image/png')
      ? 'image/png'
      : faviconHref.startsWith('data:image/webp')
        ? 'image/webp'
        : 'image/svg+xml';
  }

  return effectiveMode;
}
