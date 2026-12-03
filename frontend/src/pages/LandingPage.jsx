import { useState } from 'react';
import {
  ChevronDown,
  Eye,
  FileText,
  Lock,
  Menu,
  Monitor,
  Moon,
  RotateCcw,
  ScanSearch,
  Server,
  ShieldAlert,
  ShieldCheck,
  Sun,
  X,
} from 'lucide-react';
import Logo from '../components/Logo';
import { getStoredTheme, setStoredTheme } from '../styles/theme';
import './LandingPage.css';

const FEATURES = [
  {
    icon: ShieldCheck,
    title: 'Prompt masking',
    desc: 'Names, phone numbers, emails, and IDs are replaced consistently per session before leaving the gateway.',
  },
  {
    icon: FileText,
    title: 'Document sanitization',
    desc: 'Upload PDF, DOCX, or TXT files up to 5 MB and 20 PDF pages for full-text detection and masking.',
  },
  {
    icon: Eye,
    title: 'What the model saw',
    desc: 'Open the inspection trace under any reply to verify the exact masked prompt sent to the LLM.',
  },
  {
    icon: ShieldAlert,
    title: 'Policy blocking',
    desc: 'Policy rules detect restricted entities such as credit card numbers and block the request locally with a 403 notice.',
  },
  {
    icon: Lock,
    title: 'Private per-user chat history',
    desc: 'Google sign-in isolates saved conversations and uploaded documents to your own account.',
  },
  {
    icon: Server,
    title: 'Works with local models via Ollama',
    desc: 'Run against any local model served by Ollama on your machine with no external model API calls required.',
  },
];

const FAQ_ITEMS = [
  {
    q: 'What personal data is detected?',
    a: 'LLMGuard uses Microsoft Presidio and custom pattern recognizers to detect PERSON, EMAIL_ADDRESS, PHONE_NUMBER, LOCATION, IN_PAN, IN_AADHAAR, CREDIT_CARD, CRYPTO, IBAN_CODE, IP_ADDRESS, URL, MEDICAL_LICENSE, and US identifiers.',
  },
  {
    q: 'Does the model ever see real personal data?',
    a: 'No. Detected entities in prompts and uploaded documents are replaced with numbered placeholders locally before any request reaches the model, and policy rules can block restricted inputs outright.',
  },
  {
    q: 'What happens to my documents?',
    a: 'Uploaded PDF, DOCX, and TXT files (up to 5 MB and 20 PDF pages) have their text extracted and sanitized locally. You can review the masked preview, download the sanitized text file, or ask questions over the sanitized chunks.',
  },
  {
    q: 'Which models are supported?',
    a: 'LLMGuard forwards sanitized prompts to your configured Ollama model (such as llama3.2:3b) via OLLAMA_BASE_URL and OLLAMA_MODEL, and also supports a local mock mode for testing.',
  },
  {
    q: 'Is my chat history stored?',
    a: 'When authentication is enabled, your conversation titles and messages are stored per user in the gateway database so you can revisit threads from the sidebar.',
  },
  {
    q: 'How do I delete my chat history?',
    a: 'You can delete any individual conversation from the sidebar or limit modal (a hard delete that removes its rows and messages), or clear the current session vault mappings directly.',
  },
];

const DOC_STATS = [
  { type: 'PERSON', count: 4 },
  { type: 'EMAIL ADDRESS', count: 3 },
  { type: 'PHONE NUMBER', count: 4 },
  { type: 'LOCATION', count: 3 },
  { type: 'IN PAN', count: 2 },
];

export default function LandingPage({ onNavigateApp }) {
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [openFaq, setOpenFaq] = useState(0);
  const [theme, setTheme] = useState(() => getStoredTheme());

  const cycleTheme = () => {
    const order = ['system', 'light', 'dark'];
    const next = order[(order.indexOf(theme) + 1) % order.length];
    setTheme(setStoredTheme(next));
  };

  const selectTheme = (val) => {
    setTheme(setStoredTheme(val));
  };

  const handleGoApp = (e) => {
    e.preventDefault();
    setMobileNavOpen(false);
    onNavigateApp();
  };

  const scrollToSection = (id) => (e) => {
    e.preventDefault();
    setMobileNavOpen(false);
    const el = document.getElementById(id);
    if (el) el.scrollIntoView({ behavior: 'smooth' });
  };

  const ThemeIcon = theme === 'light' ? Sun : theme === 'dark' ? Moon : Monitor;

  return (
    <div className="lp-page">
      <a href="#main-content" className="skip-link">
        Skip to content
      </a>

      <header className="lp-header">
        <div className="lp-container lp-header-inner">
          <a href="/" className="lp-brand-link" aria-label="LLMGuard home">
            <Logo size={36} showWordmark />
          </a>

          <nav className="lp-nav" aria-label="Primary">
            <a href="#how-it-works" className="lp-nav-link" onClick={scrollToSection('how-it-works')}>
              How it works
            </a>
            <a href="#features" className="lp-nav-link" onClick={scrollToSection('features')}>
              Features
            </a>
            <a href="#faq" className="lp-nav-link" onClick={scrollToSection('faq')}>
              FAQ
            </a>
          </nav>

          <div className="lp-header-actions">
            <button
              type="button"
              className="lp-theme-btn"
              onClick={cycleTheme}
              aria-label={`Theme: ${theme}. Switch theme`}
              title={`Theme: ${theme}`}
            >
              <ThemeIcon size={16} aria-hidden="true" />
            </button>
            <a href="/app" className="lp-btn-ghost" onClick={handleGoApp}>
              Sign in
            </a>
            <a href="/app" className="lp-btn-primary" onClick={handleGoApp}>
              Get started
            </a>
          </div>

          <button
            type="button"
            className="lp-mobile-toggle"
            aria-label={mobileNavOpen ? 'Close menu' : 'Open menu'}
            aria-expanded={mobileNavOpen}
            aria-controls="mobile-nav"
            onClick={() => setMobileNavOpen((prev) => !prev)}
          >
            {mobileNavOpen ? <X size={18} aria-hidden="true" /> : <Menu size={18} aria-hidden="true" />}
          </button>
        </div>

        <nav
          id="mobile-nav"
          className={`lp-mobile-drawer ${mobileNavOpen ? 'open' : ''}`}
          aria-label="Mobile navigation"
        >
          <a href="#how-it-works" className="lp-nav-link" onClick={scrollToSection('how-it-works')}>
            How it works
          </a>
          <a href="#features" className="lp-nav-link" onClick={scrollToSection('features')}>
            Features
          </a>
          <a href="#faq" className="lp-nav-link" onClick={scrollToSection('faq')}>
            FAQ
          </a>
          <div className="lp-mobile-actions">
            <a href="/app" className="lp-btn-secondary" onClick={handleGoApp}>
              Sign in
            </a>
            <a href="/app" className="lp-btn-primary" onClick={handleGoApp}>
              Get started
            </a>
          </div>
        </nav>
      </header>

      <main id="main-content">
        {/* ── Hero ── */}
        <section className="lp-section lp-section--hero" aria-labelledby="hero-heading">
          <div className="lp-container lp-hero-grid">
            <div className="lp-hero-copy">
              <h1 id="hero-heading" className="lp-hero-title">
                Use AI without exposing personal data
              </h1>
              <p className="lp-hero-desc">
                LLMGuard scans prompts and documents locally, replaces sensitive details with
                consistent placeholders before calling a model, and restores your original values in
                the reply.
              </p>
              <div className="lp-hero-actions">
                <a href="/app" className="lp-btn-primary" onClick={handleGoApp}>
                  Get started
                </a>
                <a
                  href="#how-it-works"
                  className="lp-btn-secondary"
                  onClick={scrollToSection('how-it-works')}
                >
                  See how it works
                </a>
              </div>
            </div>

            <div className="lp-demo-panel" aria-label="Prompt sanitization example">
              <div className="lp-demo-row">
                <span className="lp-demo-label">Your prompt</span>
                <p className="lp-demo-text">
                  Draft an email for Rahul Sharma, phone 9876543210
                </p>
              </div>
              <div className="lp-demo-row lp-demo-row--muted">
                <span className="lp-demo-label">What the model receives</span>
                <div className="lp-demo-mono">
                  Draft an email for <span className="lp-ph-chip">PERSON_1</span>, phone{' '}
                  <span className="lp-ph-chip">PHONE_NUMBER_1</span>
                </div>
              </div>
              <div className="lp-demo-row">
                <span className="lp-demo-label">Restored reply</span>
                <p className="lp-demo-text">
                  Hi Rahul Sharma, following up regarding our call at 9876543210 with your
                  requested summary attached.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* ── How It Works ── */}
        <section id="how-it-works" className="lp-section" aria-labelledby="how-heading">
          <div className="lp-container">
            <div className="lp-section-header">
              <h2 id="how-heading" className="lp-section-title">
                How it works
              </h2>
              <p className="lp-section-sub">
                Every request passes through three local steps before and after the model runs.
              </p>
            </div>

            <div className="lp-steps-grid">
              <div className="lp-step-item">
                <div className="lp-step-top">
                  <span className="lp-step-num">01</span>
                  <ScanSearch size={18} aria-hidden="true" />
                </div>
                <h3 className="lp-step-title">Detect</h3>
                <p className="lp-step-desc">
                  Names, phone numbers, PAN identifiers, email addresses, and locations are found
                  locally using Presidio and custom recognizers.
                </p>
              </div>

              <div className="lp-step-item">
                <div className="lp-step-top">
                  <span className="lp-step-num">02</span>
                  <ShieldCheck size={18} aria-hidden="true" />
                </div>
                <h3 className="lp-step-title">Mask</h3>
                <p className="lp-step-desc">
                  Detected entities are replaced with consistent session placeholders like{' '}
                  <code>PERSON_1</code> and saved in a local session vault.
                </p>
              </div>

              <div className="lp-step-item">
                <div className="lp-step-top">
                  <span className="lp-step-num">03</span>
                  <RotateCcw size={18} aria-hidden="true" />
                </div>
                <h3 className="lp-step-title">Restore</h3>
                <p className="lp-step-desc">
                  The model reasons over placeholders only. Its response is inspected and real
                  values are restored locally before reaching your screen.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* ── Features ── */}
        <section id="features" className="lp-section" aria-labelledby="features-heading">
          <div className="lp-container">
            <div className="lp-section-header">
              <h2 id="features-heading" className="lp-section-title">
                Features
              </h2>
              <p className="lp-section-sub">
                Built for transparent, inspectable privacy control across chat and documents.
              </p>
            </div>

            <div className="lp-features-grid">
              {FEATURES.map((feat) => {
                const Icon = feat.icon;
                return (
                  <div key={feat.title} className="lp-feature-item">
                    <Icon size={18} className="lp-feature-icon" aria-hidden="true" />
                    <h3 className="lp-feature-title">{feat.title}</h3>
                    <p className="lp-feature-desc">{feat.desc}</p>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* ── Documents ── */}
        <section className="lp-section" aria-labelledby="documents-heading">
          <div className="lp-container lp-two-col">
            <div>
              <h2 id="documents-heading" className="lp-section-title">
                Sanitize documents before you share or query them
              </h2>
              <p className="lp-section-sub">
                Drop a PDF, DOCX, or TXT file to extract text, mask sensitive entities across the
                full document, and inspect the result before asking questions.
              </p>
              <ul className="lp-bullet-list">
                <li>Supports PDF, DOCX, and TXT files up to 5 MB and 20 PDF pages</li>
                <li>Inspect the full sanitized text and placeholder tokens in a preview modal</li>
                <li>Download a clean <code>_sanitized.txt</code> copy at any time</li>
                <li>Ask follow-up questions over sanitized document chunks</li>
              </ul>
            </div>

            <div className="lp-doc-mock" aria-label="Document sanitization preview example">
              <div className="lp-doc-mock-header">
                <span className="lp-doc-filename">client_agreement.pdf</span>
                <span className="lp-doc-stat">16 entities protected</span>
              </div>
              <table className="lp-doc-table">
                <thead>
                  <tr>
                    <th>Entity Type</th>
                    <th style={{ textAlign: 'right' }}>Count</th>
                  </tr>
                </thead>
                <tbody>
                  {DOC_STATS.map((row) => (
                    <tr key={row.type}>
                      <td>{row.type}</td>
                      <td className="num">{row.count}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="lp-doc-snippet">
                Prepared for <span className="lp-ph-chip">PERSON_1</span> (PAN{' '}
                <span className="lp-ph-chip">IN_PAN_1</span>) in{' '}
                <span className="lp-ph-chip">LOCATION_1</span>. Contact{' '}
                <span className="lp-ph-chip">EMAIL_ADDRESS_1</span>.
              </div>
            </div>
          </div>
        </section>

        {/* ── Privacy and Control ── */}
        <section className="lp-section" aria-labelledby="privacy-heading">
          <div className="lp-container">
            <div className="lp-section-header">
              <h2 id="privacy-heading" className="lp-section-title">
                Privacy and control
              </h2>
              <p className="lp-section-sub">
                Straightforward guarantees about what the gateway stores and how it handles your data.
              </p>
            </div>

            <div className="lp-privacy-grid">
              <div className="lp-privacy-item">
                <Lock size={17} className="lp-privacy-icon" aria-hidden="true" />
                <div>
                  <h3>Scoped to your account</h3>
                  <p>
                    Each signed-in user sees only their own conversations and uploaded documents.
                  </p>
                </div>
              </div>

              <div className="lp-privacy-item">
                <ShieldCheck size={17} className="lp-privacy-icon" aria-hidden="true" />
                <div>
                  <h3>Masked before model calls</h3>
                  <p>
                    Sensitive values are replaced locally before prompts or document chunks reach
                    the model.
                  </p>
                </div>
              </div>

              <div className="lp-privacy-item">
                <RotateCcw size={17} className="lp-privacy-icon" aria-hidden="true" />
                <div>
                  <h3>Hard deletion on demand</h3>
                  <p>
                    Deleting a chat permanently removes the conversation and its saved messages.
                  </p>
                </div>
              </div>

              <div className="lp-privacy-item">
                <Eye size={17} className="lp-privacy-icon" aria-hidden="true" />
                <div>
                  <h3>Bounded history limits</h3>
                  <p>
                    Per-user conversation limits keep saved history manageable and under your control.
                  </p>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* ── FAQ ── */}
        <section id="faq" className="lp-section" aria-labelledby="faq-heading">
          <div className="lp-container">
            <div className="lp-section-header">
              <h2 id="faq-heading" className="lp-section-title">
                Frequently asked questions
              </h2>
            </div>

            <div className="lp-faq-list">
              {FAQ_ITEMS.map((item, idx) => {
                const isOpen = openFaq === idx;
                const panelId = `faq-panel-${idx}`;
                return (
                  <div key={item.q} className="lp-faq-item">
                    <button
                      type="button"
                      className="lp-faq-trigger"
                      aria-expanded={isOpen}
                      aria-controls={panelId}
                      onClick={() => setOpenFaq(isOpen ? -1 : idx)}
                    >
                      <span>{item.q}</span>
                      <ChevronDown
                        size={17}
                        className={`lp-faq-chevron ${isOpen ? 'open' : ''}`}
                        aria-hidden="true"
                      />
                    </button>
                    {isOpen && (
                      <div id={panelId} className="lp-faq-panel">
                        {item.a}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* ── Final CTA ── */}
        <section className="lp-cta-section" aria-labelledby="cta-heading">
          <div className="lp-container lp-cta-box">
            <Logo size={120} />
            <h2 id="cta-heading">Start a protected conversation</h2>
            <p>Mask sensitive data before it reaches the model.</p>
            <a href="/app" className="lp-btn-primary" onClick={handleGoApp}>
              Get started
            </a>
          </div>
        </section>
      </main>

      <footer className="lp-footer">
        <div className="lp-container lp-footer-inner">
          <div className="lp-footer-brand">
            <Logo size={28} showWordmark />
            <p className="lp-footer-tagline">
              Local PII masking gateway for private LLM chats and documents.
            </p>
          </div>

          <div className="lp-footer-right">
            <a href="#how-it-works" className="lp-nav-link" onClick={scrollToSection('how-it-works')}>
              How it works
            </a>
            <a href="#features" className="lp-nav-link" onClick={scrollToSection('features')}>
              Features
            </a>
            <a href="#faq" className="lp-nav-link" onClick={scrollToSection('faq')}>
              FAQ
            </a>
            <a href="/app" className="lp-nav-link" onClick={handleGoApp}>
              Sign in
            </a>

            <div className="lp-theme-segment" role="group" aria-label="Theme preference">
              {['system', 'light', 'dark'].map((opt) => (
                <button
                  key={opt}
                  type="button"
                  className={`lp-theme-opt ${theme === opt ? 'active' : ''}`}
                  aria-pressed={theme === opt}
                  onClick={() => selectTheme(opt)}
                >
                  {opt.charAt(0).toUpperCase() + opt.slice(1)}
                </button>
              ))}
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
}
