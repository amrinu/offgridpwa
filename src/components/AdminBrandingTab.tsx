import React, { useEffect, useRef, useState } from 'react';
import {
  BRAND_COLOR_SWATCHES,
  DEFAULT_BRAND_APP_NAME,
  DEFAULT_BRAND_ORG_NAME,
  DEFAULT_WELCOME_HEADLINE,
  deriveBrandTokens,
  normalizeHexColor,
  validateAndSanitizeLogoDataUrl,
} from '../lib/brandTheme';
import type { BrandingConfig, StarterPromptItem, ThemeMode, TopicCategory } from '../types';
import { IconPalette, IconUpload } from './Icons';

interface AdminBrandingTabProps {
  branding: BrandingConfig;
  categories: TopicCategory[];
  busy: boolean;
  onSaveBranding: (patch: Partial<BrandingConfig>) => Promise<void>;
  onResetBranding: () => Promise<void>;
}

export const AdminBrandingTab: React.FC<AdminBrandingTabProps> = ({
  branding,
  categories,
  busy,
  onSaveBranding,
  onResetBranding,
}) => {
  const [appName, setAppName] = useState(branding.appName);
  const [orgName, setOrgName] = useState(branding.organizationName);
  const [headline, setHeadline] = useState(branding.welcomeHeadline);
  const [subtitle, setSubtitle] = useState(branding.welcomeSubtitle);
  const [primaryColor, setPrimaryColor] = useState(branding.primaryColor);
  const [defaultTheme, setDefaultTheme] = useState<ThemeMode>(branding.defaultTheme);
  const [logoDataUrl, setLogoDataUrl] = useState<string | null>(branding.logoDataUrl);
  const [banner, setBanner] = useState(branding.broadcastBanner);
  const [disclaimer, setDisclaimer] = useState(branding.footerDisclaimer);
  const [starters, setStarters] = useState<StarterPromptItem[]>(branding.starterPrompts);
  const [previewMode, setPreviewMode] = useState<'light' | 'dark'>(
    branding.defaultTheme === 'dark' ? 'dark' : 'light'
  );
  const [logoError, setLogoError] = useState<string | null>(null);
  const lastSyncedRevRef = useRef<number>(branding.revision);
  const isDirtyRef = useRef<boolean>(false);

  useEffect(() => {
    // Only refresh local draft state when server branding revision changes and user has no unsaved edits
    if (branding.revision === lastSyncedRevRef.current) return;
    if (isDirtyRef.current) return;
    lastSyncedRevRef.current = branding.revision;
    setAppName(branding.appName);
    setOrgName(branding.organizationName);
    setHeadline(branding.welcomeHeadline);
    setSubtitle(branding.welcomeSubtitle);
    setPrimaryColor(branding.primaryColor);
    setDefaultTheme(branding.defaultTheme);
    setLogoDataUrl(branding.logoDataUrl);
    setBanner(branding.broadcastBanner);
    setDisclaimer(branding.footerDisclaimer);
    setStarters(branding.starterPrompts);
  }, [branding]);

  const normalizedHex = normalizeHexColor(primaryColor);
  const previewTokens = deriveBrandTokens(normalizedHex, previewMode);
  const lightTokens = deriveBrandTokens(normalizedHex, 'light');
  const darkTokens = deriveBrandTokens(normalizedHex, 'dark');

  const handleLogoFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    setLogoError(null);
    if (!file) return;

    const validTypes = ['image/svg+xml', 'image/png', 'image/webp'];
    const extOk = /\.(svg|png|webp)$/i.test(file.name);
    if (!validTypes.includes(file.type) && !extOk) {
      setLogoError('Unsupported format. Please upload an .svg, .png, or .webp logo (max 256 KB).');
      return;
    }
    if (file.size > 256 * 1024) {
      setLogoError('Logo exceeds 256 KB maximum limit.');
      return;
    }

    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read logo file'));
        reader.readAsDataURL(file);
      });
      const safe = validateAndSanitizeLogoDataUrl(dataUrl);
      setLogoDataUrl(safe);
    } catch (err) {
      setLogoError(err instanceof Error ? err.message : 'Invalid logo image');
    }
  };

  const handleUpdateStarter = (idx: number, patch: Partial<StarterPromptItem>) => {
    setStarters((prev) => prev.map((item, i) => (i === idx ? { ...item, ...patch } : item)));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLogoError(null);
    await onSaveBranding({
      appName: appName.trim() || DEFAULT_BRAND_APP_NAME,
      organizationName: orgName.trim() || DEFAULT_BRAND_ORG_NAME,
      welcomeHeadline: headline.trim() || DEFAULT_WELCOME_HEADLINE,
      welcomeSubtitle: subtitle.trim(),
      primaryColor: normalizedHex,
      defaultTheme,
      logoDataUrl,
      broadcastBanner: banner.trim(),
      footerDisclaimer: disclaimer.trim(),
      starterPrompts: starters,
    });
    isDirtyRef.current = false;
  };

  const previewBg = previewMode === 'dark' ? '#1A1E28' : '#FFFFFF';
  const previewElevated = previewMode === 'dark' ? '#212634' : '#F6F8FB';
  const previewInk = previewMode === 'dark' ? '#F3F6FB' : '#0D1829';
  const previewMuted = previewMode === 'dark' ? '#95A3B8' : '#4C5D75';
  const previewBorder = previewMode === 'dark' ? '#2C3345' : '#DBE3EE';

  return (
    <div className="branding-studio-grid" id="admin-branding-studio">
      {/* Left: Branding & White-Label Form */}
      <form
        className="admin-panel-card"
        onSubmit={handleSubmit}
        onChange={() => {
          isDirtyRef.current = true;
        }}
      >
        <div className="vault-section-header">
          <div>
            <h3 className="vault-section-title" style={{ display: 'inline-flex', alignItems: 'center', gap: '7px' }}>
              <IconPalette size={16} />
              App Appearance &amp; Identity
            </h3>
            <p className="vault-desc" style={{ marginTop: '3px' }}>
              Changes appear immediately for connected users and stay saved offline.
            </p>
          </div>
          <span className="status-chip ready">VERSION #{branding.revision}</span>
        </div>

        <div className="setting-row-2col">
          <div className="setting-field">
            <label htmlFor="brand-input-app-name" className="setting-label">
              Application Name
            </label>
            <input
              id="brand-input-app-name"
              type="text"
              className="setting-input"
              maxLength={64}
              value={appName}
              onChange={(e) => setAppName(e.target.value)}
              required
            />
          </div>

          <div className="setting-field">
            <label htmlFor="brand-input-org-name" className="setting-label">
              Organization / Agency Name
            </label>
            <input
              id="brand-input-org-name"
              type="text"
              className="setting-input"
              maxLength={120}
              value={orgName}
              onChange={(e) => setOrgName(e.target.value)}
              required
            />
          </div>
        </div>

        <div className="setting-field">
          <label htmlFor="brand-input-headline" className="setting-label">
            Welcome Canvas Headline
          </label>
          <input
            id="brand-input-headline"
            type="text"
            className="setting-input"
            maxLength={120}
            value={headline}
            onChange={(e) => setHeadline(e.target.value)}
            required
          />
        </div>

        <div className="setting-field">
          <label htmlFor="brand-input-subtitle" className="setting-label">
            Welcome Canvas Subtitle / Tagline
          </label>
          <textarea
            id="brand-input-subtitle"
            className="admin-textarea"
            style={{ minHeight: '62px' }}
            maxLength={260}
            value={subtitle}
            onChange={(e) => setSubtitle(e.target.value)}
          />
        </div>

        {/* Custom Brand Emblem / Logo Upload */}
        <div className="setting-field">
          <span className="setting-label">Brand Emblem / Logo (.svg, .png, .webp · max 256 KB)</span>
          <div className="logo-upload-row">
            <img
              src={logoDataUrl || '/icons/icon.svg'}
              alt="Brand emblem preview"
              className="logo-preview-thumb"
            />
            <label className="btn-secondary compact file-upload-label">
              <IconUpload size={14} />
              <span>Upload Logo</span>
              <input
                id="input-brand-logo-upload"
                type="file"
                accept=".svg,.png,.webp,image/svg+xml,image/png,image/webp"
                className="sr-only"
                onChange={handleLogoFile}
              />
            </label>
            {logoDataUrl && (
              <button
                id="btn-reset-brand-logo"
                type="button"
                className="btn-secondary compact"
                onClick={() => {
                  isDirtyRef.current = true;
                  setLogoDataUrl(null);
                }}
              >
                Reset Default Emblem
              </button>
            )}
          </div>
          {logoError && <div className="error-note">{logoError}</div>}
        </div>

        {/* Curated Swatches + Custom Color Picker */}
        <div className="setting-field">
          <span className="setting-label">Primary Theme Color (Auto-adjusted for easy reading)</span>
          <div className="swatch-grid">
            {BRAND_COLOR_SWATCHES.map((sw) => (
              <button
                key={sw.id}
                id={`brand-swatch-${sw.id}`}
                type="button"
                className={`swatch-btn ${normalizedHex === sw.hex ? 'selected' : ''}`}
                onClick={() => {
                  isDirtyRef.current = true;
                  setPrimaryColor(sw.hex);
                }}
              >
                <span className="swatch-dot" style={{ backgroundColor: sw.hex }} />
                <span>{sw.name}</span>
              </button>
            ))}
          </div>

          <div className="color-picker-row">
            <input
              id="brand-input-color-picker"
              type="color"
              className="color-native-input"
              aria-label="Custom primary brand color picker"
              value={normalizedHex}
              onChange={(e) => setPrimaryColor(e.target.value)}
            />
            <input
              id="brand-input-color-hex"
              type="text"
              className="setting-input"
              style={{ maxWidth: '130px', fontFamily: 'var(--font-mono)' }}
              aria-label="Custom primary hex color"
              value={primaryColor}
              onChange={(e) => setPrimaryColor(e.target.value)}
            />
            <span className="status-chip ready" id="brand-contrast-badge">
              Good contrast · Light {lightTokens.primaryButtonContrast}:1 · Dark{' '}
              {darkTokens.primaryButtonContrast}:1
            </span>
          </div>
        </div>

        <div className="setting-row-2col">
          <div className="setting-field">
            <label htmlFor="brand-select-theme" className="setting-label">
              Default Organization Theme
            </label>
            <select
              id="brand-select-theme"
              className="setting-select"
              value={defaultTheme}
              onChange={(e) => {
                const next = e.target.value as ThemeMode;
                setDefaultTheme(next);
                if (next === 'dark' || next === 'light') setPreviewMode(next);
              }}
            >
              <option value="light">Light</option>
              <option value="dark">Dark</option>
              <option value="system">Match Device Setting</option>
            </select>
          </div>

          <div className="setting-field">
            <label htmlFor="brand-input-banner" className="setting-label">
              Broadcast Notice Banner (Optional)
            </label>
            <input
              id="brand-input-banner"
              type="text"
              className="setting-input"
              placeholder="e.g., Severe Weather Advisory: Force Majeure Policy EMG-2026-01 Active"
              value={banner}
              onChange={(e) => setBanner(e.target.value)}
            />
          </div>
        </div>

        <div className="setting-field">
          <label htmlFor="brand-input-disclaimer" className="setting-label">
            Composer Footer / Policy Disclaimer
          </label>
          <input
            id="brand-input-disclaimer"
            type="text"
            className="setting-input"
            value={disclaimer}
            onChange={(e) => setDisclaimer(e.target.value)}
          />
        </div>

        {/* Starter Prompt Cards Editor */}
        <div className="setting-field">
          <span className="setting-label">
            Welcome Canvas Starter Prompt Cards ({starters.length})
          </span>
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            {starters.map((card, idx) => (
              <div key={card.id} className="starter-editor-row">
                <div className="setting-row-2col">
                  <input
                    id={`brand-starter-title-${idx}`}
                    type="text"
                    className="setting-input"
                    aria-label={`Starter card ${idx + 1} title`}
                    placeholder="Card headline"
                    value={card.title}
                    onChange={(e) => handleUpdateStarter(idx, { title: e.target.value })}
                  />
                  <div style={{ display: 'flex', gap: '6px' }}>
                    <select
                      className="setting-select"
                      aria-label={`Starter card ${idx + 1} category`}
                      value={card.category}
                      onChange={(e) =>
                        handleUpdateStarter(idx, {
                          category: e.target.value,
                        })
                      }
                    >
                      {categories.map((cat) => (
                        <option key={cat.id} value={cat.id}>
                          {cat.shortLabel}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      className="setting-input"
                      aria-label={`Starter card ${idx + 1} badge`}
                      placeholder="Badge"
                      value={card.badge}
                      onChange={(e) => handleUpdateStarter(idx, { badge: e.target.value })}
                    />
                  </div>
                </div>
                <input
                  id={`brand-starter-prompt-${idx}`}
                  type="text"
                  className="setting-input"
                  aria-label={`Starter card ${idx + 1} prompt`}
                  placeholder="Field question to run on click"
                  value={card.prompt}
                  onChange={(e) => handleUpdateStarter(idx, { prompt: e.target.value })}
                />
              </div>
            ))}
          </div>
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
            flexWrap: 'wrap',
            paddingTop: '6px',
            borderTop: '1px solid var(--hairline)',
          }}
        >
          <button
            id="btn-reset-branding"
            type="button"
            className="btn-secondary"
            disabled={busy}
            onClick={() => {
              void onResetBranding().then(() => {
                isDirtyRef.current = false;
              });
            }}
          >
            Restore Default Branding
          </button>
          <button id="btn-save-branding" type="submit" className="btn-primary" disabled={busy}>
            {busy ? 'Saving...' : 'Save & Publish Branding'}
          </button>
        </div>
      </form>

      {/* Right: Sticky Live Split-Screen Preview */}
      <div className="brand-preview-sticky">
        <div className="admin-panel-card" style={{ gap: '10px' }}>
          <div className="vault-section-header">
            <h3 className="vault-section-title">Live Client Preview</h3>
            <div style={{ display: 'flex', gap: '4px' }}>
              <button
                type="button"
                className={`filter-pill ${previewMode === 'light' ? 'selected' : ''}`}
                onClick={() => setPreviewMode('light')}
              >
                Light
              </button>
              <button
                type="button"
                className={`filter-pill ${previewMode === 'dark' ? 'selected' : ''}`}
                onClick={() => setPreviewMode('dark')}
              >
                Dark
              </button>
            </div>
          </div>

          <div
            id="brand-live-preview-card"
            className="brand-live-mock"
            style={{ background: previewBg, color: previewInk, borderColor: previewBorder }}
          >
            <div className="brand-mock-header">
              <div className="brand-mock-brand">
                <img
                  src={logoDataUrl || '/icons/icon.svg'}
                  alt="Preview logo"
                  className="brand-mock-logo"
                  style={{ background: previewElevated }}
                />
                <div style={{ minWidth: 0 }}>
                  <div
                    style={{
                      fontSize: '0.82rem',
                      fontWeight: 700,
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                  >
                    {appName || DEFAULT_BRAND_APP_NAME}
                  </div>
                  <div
                    style={{
                      fontSize: '0.64rem',
                      color: previewMuted,
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                  >
                    {orgName}
                  </div>
                </div>
              </div>
              <span
                className="brand-mock-pill"
                style={{
                  background: previewTokens.softBg,
                  color: previewTokens.softInk,
                  border: `1px solid ${previewTokens.border}`,
                }}
              >
                Online
              </span>
            </div>

            {banner.trim() && (
              <div
                style={{
                  padding: '6px 12px',
                  fontSize: '0.7rem',
                  fontWeight: 600,
                  textAlign: 'center',
                  background: previewTokens.softBg,
                  color: previewTokens.softInk,
                  borderBottom: `1px solid ${previewTokens.border}`,
                }}
              >
                {banner}
              </div>
            )}

            <div className="brand-mock-body">
              <div
                style={{
                  width: '44px',
                  height: '44px',
                  borderRadius: '13px',
                  background: previewTokens.softBg,
                  border: `1px solid ${previewTokens.border}`,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  padding: '6px',
                }}
              >
                <img
                  src={logoDataUrl || '/icons/icon.svg'}
                  alt=""
                  style={{ width: '100%', height: '100%', objectFit: 'contain' }}
                />
              </div>

              <div style={{ fontSize: '0.96rem', fontWeight: 700, lineHeight: 1.25 }}>
                {headline || DEFAULT_WELCOME_HEADLINE}
              </div>
              <div style={{ fontSize: '0.74rem', color: previewMuted, lineHeight: 1.45 }}>
                {subtitle}
              </div>

              <div
                style={{
                  width: '100%',
                  display: 'grid',
                  gridTemplateColumns: '1fr 1fr',
                  gap: '6px',
                  textAlign: 'left',
                  marginTop: '4px',
                }}
              >
                {starters.slice(0, 2).map((s) => (
                  <div
                    key={s.id}
                    style={{
                      padding: '8px',
                      borderRadius: '10px',
                      background: previewElevated,
                      border: `1px solid ${previewBorder}`,
                    }}
                  >
                    <div
                      style={{
                        fontSize: '0.6rem',
                        fontWeight: 700,
                        color: previewTokens.softInk,
                        marginBottom: '2px',
                      }}
                    >
                      {s.badge}
                    </div>
                    <div style={{ fontSize: '0.7rem', fontWeight: 600, lineHeight: 1.3 }}>
                      {s.title}
                    </div>
                  </div>
                ))}
              </div>

              <button
                type="button"
                className="brand-mock-cta"
                style={{
                  background: previewTokens.primary,
                  color: previewTokens.onPrimary,
                  marginTop: '4px',
                }}
              >
                + New Field Inquiry
              </button>
            </div>
          </div>

          <div className="kv-metrics">
            <div className="kv-metric-box">
              <div className="kv-metric-label">Button Readability</div>
              <div className="kv-metric-value">
                {previewTokens.primaryButtonContrast}:1 (Easy to read ✓)
              </div>
            </div>
            <div className="kv-metric-box">
              <div className="kv-metric-label">Label Readability</div>
              <div className="kv-metric-value">
                {previewTokens.softTextContrast}:1 (Easy to read ✓)
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
