/* Pre-paint zero-flash bootstrapper (CSP script-src 'self' compliant) */
(function () {
  try {
    var root = document.documentElement;
    var brandRaw = localStorage.getItem('offgridpwa_branding_v1');
    var brand = brandRaw ? JSON.parse(brandRaw) : null;
    var savedTheme = localStorage.getItem('offgridpwa_theme_v1');
    var pref =
      savedTheme === 'light' || savedTheme === 'dark' || savedTheme === 'system'
        ? savedTheme
        : brand && (brand.defaultTheme === 'dark' || brand.defaultTheme === 'system')
          ? brand.defaultTheme
          : 'light';
    var effective =
      pref === 'system'
        ? window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches
          ? 'dark'
          : 'light'
        : pref;

    root.dataset.theme = effective;
    if (effective === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }

    // Restore precomputed WCAG AA brand accent CSS tokens pre-paint (strictly format-validated)
    var cssColorRe = /^(?:#[0-9a-fA-F]{3,8}|rgba?\([0-9.,\s%]+\))$/;
    var setSafeCss = function (prop, val) {
      if (typeof val === 'string' && cssColorRe.test(val.trim())) {
        root.style.setProperty(prop, val.trim());
      }
    };
    var tokensRaw = localStorage.getItem('offgridpwa_brand_tokens_v1');
    if (tokensRaw) {
      var tokenBundle = JSON.parse(tokensRaw);
      var modeTokens = tokenBundle && tokenBundle[effective];
      if (modeTokens && typeof modeTokens === 'object') {
        setSafeCss('--brand-primary', modeTokens.primary);
        setSafeCss('--brand-on-primary', modeTokens.onPrimary);
        setSafeCss('--brand-hover', modeTokens.hover);
        setSafeCss('--brand-soft', modeTokens.softBg);
        setSafeCss('--brand-soft-ink', modeTokens.softInk);
        setSafeCss('--brand-border', modeTokens.border);
        setSafeCss('--brand-ring', modeTokens.ring);
      }
    }

    var metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', effective === 'dark' ? '#13161E' : '#EFF2F6');
    }

    if (brand && typeof brand.appName === 'string' && brand.appName.trim()) {
      document.title = brand.organizationName
        ? brand.appName + ' | ' + brand.organizationName
        : brand.appName;
    }
    if (
      brand &&
      typeof brand.logoDataUrl === 'string' &&
      /^data:image\/(?:png|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/.test(brand.logoDataUrl)
    ) {
      var icon = document.querySelector('link[rel="icon"]');
      if (icon) {
        icon.setAttribute('href', brand.logoDataUrl);
      }
    }
  } catch (e) {
    // Non-fatal
  }

  window.addEventListener('beforeinstallprompt', function (event) {
    event.preventDefault();
    window.__offgridpwaDeferredPrompt = event;
    window.dispatchEvent(new Event('offgridpwa-install-prompt-ready'));
  });
})();
