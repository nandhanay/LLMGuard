import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Download,
  Eye,
  FileText,
  Lock,
  MessageSquare,
  Paperclip,
  Plus,
  RefreshCw,
  Send,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  deleteSession,
  fetchHealth,
  GatewayError,
  getDocumentPreview,
  getDownloadUrl,
  sendChat,
  uploadDocument,
} from './api';
import './App.css';

const PRESET_PROMPTS = [
  {
    title: 'General Question (No PII)',
    text: 'Explain how TLS encryption works in simple terms.',
    danger: false,
  },
  {
    title: 'PII: Name + Email + Phone',
    text: 'My name is Rahul Sharma, email rahul@test.com, phone +91 98765 43210. Can you confirm my details?',
    danger: false,
  },
  {
    title: 'PII: PAN + Location',
    text: 'Check tax clearance status for PAN AADPE7873B registered in Bengaluru.',
    danger: false,
  },
  {
    title: 'Multi-Person + Aliases',
    text: 'Schedule a meeting between Dr. Priya Deshmukh (priya.d@hospital.org) and Mr. Arjun Reddy (+91 87654 32100) in Delhi.',
    danger: false,
  },
  {
    title: 'Policy Block (403 Credit Card)',
    text: 'Please process my credit card 4111-1111-1111-1111 for payment.',
    danger: true,
  },
];

const PLACEHOLDER_REGEX = /(\b[A-Z][A-Z_]+_\d+\b|\[REDACTED_[A-Z_]+\])/g;

function renderHighlightedText(text) {
  if (!text) return null;
  const parts = text.split(PLACEHOLDER_REGEX);
  return parts.map((part, idx) => {
    if (!part) return null;
    if (part.startsWith('[REDACTED_')) {
      return (
        <span key={idx} className="ph-chip redacted">
          {part}
        </span>
      );
    }
    if (/^[A-Z][A-Z_]+_\d+$/.test(part)) {
      return (
        <span key={idx} className="ph-chip">
          {part}
        </span>
      );
    }
    return <span key={idx}>{part}</span>;
  });
}

function entityColor(type) {
  const colors = {
    PERSON: '#818cf8',
    EMAIL_ADDRESS: '#34d399',
    PHONE_NUMBER: '#fbbf24',
    LOCATION: '#f472b6',
    IN_PAN: '#fb923c',
    IN_AADHAAR: '#f87171',
    CREDIT_CARD: '#f87171',
    URL: '#38bdf8',
  };
  return colors[type] || '#94a3b8';
}

function formatFileSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function mergeEntityCounts(a = {}, b = {}) {
  const merged = { ...a };
  for (const [k, v] of Object.entries(b)) {
    merged[k] = (merged[k] || 0) + v;
  }
  return merged;
}

export default function App() {
  const [sessions, setSessions] = useState(['session-1']);
  const [activeSession, setActiveSession] = useState('session-1');
  const [messagesBySession, setMessagesBySession] = useState({ 'session-1': [] });
  const [input, setInput] = useState('');
  const [attachedFile, setAttachedFile] = useState(null);
  const [dragOver, setDragOver] = useState(false);
  const [sending, setSending] = useState(false);
  const [wiping, setWiping] = useState(false);
  const [health, setHealth] = useState(null);
  const [healthError, setHealthError] = useState(false);
  const [toast, setToast] = useState({ text: '', type: '' });
  const [expandedTraces, setExpandedTraces] = useState({});
  const [previewModal, setPreviewModal] = useState(null);

  const endRef = useRef(null);
  const fileInputRef = useRef(null);

  const refreshHealth = useCallback(async () => {
    try {
      const data = await fetchHealth();
      setHealth(data);
      setHealthError(false);
    } catch {
      setHealth(null);
      setHealthError(true);
    }
  }, []);

  useEffect(() => {
    let active = true;
    const poll = async () => {
      try {
        const data = await fetchHealth();
        if (active) {
          setHealth(data);
          setHealthError(false);
        }
      } catch {
        if (active) {
          setHealth(null);
          setHealthError(true);
        }
      }
    };
    void poll();
    const timer = setInterval(() => {
      void poll();
    }, 15000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);

  const activeMessages = messagesBySession[activeSession] || [];

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [activeMessages.length, sending]);

  const showToast = useCallback((text, type = 'info') => {
    setToast({ text, type });
    setTimeout(() => setToast({ text: '', type: '' }), 5000);
  }, []);

  const appendMessage = (sessionId, msg) => {
    setMessagesBySession((prev) => ({
      ...prev,
      [sessionId]: [...(prev[sessionId] || []), msg],
    }));
  };

  const toggleTrace = (id) => {
    setExpandedTraces((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleCreateSession = () => {
    const nextId = `session-${sessions.length + 1}`;
    setSessions((prev) => [...prev, nextId]);
    setMessagesBySession((prev) => ({ ...prev, [nextId]: [] }));
    setActiveSession(nextId);
    setAttachedFile(null);
  };

  const handleWipeSession = async () => {
    setWiping(true);
    try {
      const res = await deleteSession(activeSession);
      setMessagesBySession((prev) => ({ ...prev, [activeSession]: [] }));
      setAttachedFile(null);
      showToast(
        `Cleared ${activeSession}: ${res.mappings_deleted} vault mapping(s) deleted.`,
        'success'
      );
    } catch (err) {
      showToast(err.message || 'Could not clear session.', 'error');
    } finally {
      setWiping(false);
    }
  };

  const validateAndAttachFile = useCallback(
    (file) => {
      if (!file) return;
      const ext = file.name.split('.').pop()?.toLowerCase();
      if (!['pdf', 'docx', 'doc', 'txt'].includes(ext)) {
        showToast(`Unsupported file type: .${ext}. Use PDF, DOCX, or TXT.`, 'error');
        return;
      }
      if (file.size > 5 * 1024 * 1024) {
        showToast('File too large. Maximum size is 5 MB.', 'error');
        return;
      }
      setAttachedFile(file);
    },
    [showToast]
  );

  const handleFileSelect = (e) => {
    const file = e.target.files?.[0];
    if (file) validateAndAttachFile(file);
    e.target.value = '';
  };

  const handleDrop = useCallback(
    (e) => {
      e.preventDefault();
      setDragOver(false);
      const file = e.dataTransfer?.files?.[0];
      if (file) validateAndAttachFile(file);
    },
    [validateAndAttachFile]
  );

  const handleDragOver = (e) => {
    e.preventDefault();
    setDragOver(true);
  };

  const handleDragLeave = (e) => {
    if (!e.currentTarget.contains(e.relatedTarget)) {
      setDragOver(false);
    }
  };

  const sendMessageOrDocument = async (overrideText = null) => {
    const trimmed = (overrideText !== null ? overrideText : input).trim();
    const fileToSend = overrideText !== null ? null : attachedFile;

    if ((!trimmed && !fileToSend) || sending) return;

    const currentSession = activeSession;
    if (overrideText === null) {
      setInput('');
      setAttachedFile(null);
    }

    appendMessage(currentSession, {
      id: crypto.randomUUID(),
      role: 'user',
      text: trimmed,
      attachment: fileToSend
        ? { name: fileToSend.name, size: fileToSend.size }
        : null,
    });

    setSending(true);
    try {
      if (fileToSend) {
        const data = await uploadDocument(currentSession, fileToSend, trimmed, true);
        const totalEntities = data.entities_found + (data.question_entities_found || 0);
        const combinedCounts = mergeEntityCounts(
          data.entity_counts,
          data.question_entity_counts
        );

        appendMessage(currentSession, {
          id: crypto.randomUUID(),
          role: 'assistant',
          text:
            data.answer ||
            `Scanned ${data.filename}: ${data.entities_found} sensitive entities detected and masked.`,
          piiDetected: totalEntities > 0,
          entitiesFound: totalEntities,
          entityTypes: combinedCounts,
          processingTimeMs: data.processing_time_ms,
          sanitizedPrompt: data.sanitized_question,
          sanitizedDocument: data.sanitized_text,
          docInfo: {
            docId: data.doc_id,
            filename: data.filename,
            downloadUrl: getDownloadUrl(data.doc_id),
            pageCount: data.page_count,
            chunksCount: data.chunks_count,
            docEntities: data.entities_found,
          },
        });
      } else {
        const data = await sendChat(currentSession, trimmed);
        appendMessage(currentSession, {
          id: crypto.randomUUID(),
          role: 'assistant',
          text: data.reply,
          sanitizedPrompt: data.sanitized_prompt,
          piiDetected: data.pii_detected,
          entitiesFound: data.entities_found,
          entityTypes: data.entity_types || {},
          processingTimeMs: data.processing_time_ms,
        });
      }
    } catch (err) {
      if (err instanceof GatewayError && err.code === 'POLICY_BLOCKED') {
        appendMessage(currentSession, {
          id: crypto.randomUUID(),
          role: 'blocked',
          text: err.message,
        });
      } else {
        appendMessage(currentSession, {
          id: crypto.randomUUID(),
          role: 'error',
          text: err.message || 'Failed to reach LLMGuard gateway.',
        });
      }
    } finally {
      setSending(false);
    }
  };

  const handleSend = async (e) => {
    e?.preventDefault();
    await sendMessageOrDocument();
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSend();
    }
  };

  const handleOpenPreview = async (docId, fallbackFilename) => {
    try {
      const data = await getDocumentPreview(docId);
      setPreviewModal({
        filename: data.filename || fallbackFilename,
        text: data.sanitized_text,
      });
    } catch {
      showToast('Failed to load full sanitized preview.', 'error');
    }
  };

  const healthStatus = healthError
    ? 'offline'
    : health?.status === 'ok'
      ? 'ok'
      : 'degraded';

  return (
    <div className="layout">
      {/* ── Sidebar ── */}
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-icon">
            <Shield size={19} />
          </div>
          <div>
            <h1>LLMGuard</h1>
            <p>Privacy-Aware LLM Gateway</p>
          </div>
        </div>

        <div>
          <div className="section-header">
            <span>Sessions</span>
            <button className="icon-btn" onClick={handleCreateSession} type="button">
              <Plus size={14} /> New
            </button>
          </div>

          <div className="session-list">
            {sessions.map((id) => (
              <button
                key={id}
                type="button"
                className={`session-item ${id === activeSession ? 'active' : ''}`}
                onClick={() => {
                  setActiveSession(id);
                  setAttachedFile(null);
                }}
              >
                <span>{id}</span>
                <span className="session-count">
                  {(messagesBySession[id] || []).length}
                </span>
              </button>
            ))}
          </div>

          <button
            className="wipe-btn"
            type="button"
            onClick={handleWipeSession}
            disabled={wiping}
          >
            <Trash2 size={14} />
            {wiping ? 'Wiping...' : 'Wipe Session Vault'}
          </button>
        </div>

        <div>
          <div className="section-header">
            <span>Document Upload</span>
          </div>
          <button
            type="button"
            className="upload-sidebar-btn"
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload size={15} />
            <div>
              <strong>Attach PDF, DOCX, or TXT</strong>
              <span>Sanitize &amp; analyze in chat (≤ 5 MB)</span>
            </div>
          </button>
        </div>

        <div>
          <div className="section-header">
            <span>Demo Presets</span>
          </div>
          <div className="presets">
            {PRESET_PROMPTS.map((preset) => (
              <button
                key={preset.title}
                type="button"
                className="preset-btn"
                onClick={() => setInput(preset.text)}
              >
                <span className={`preset-title ${preset.danger ? 'danger' : ''}`}>
                  {preset.title}
                </span>
                <span className="preset-text">{preset.text}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="sidebar-footer">
          <Lock size={12} />
          <span>Raw PII never leaves the gateway</span>
        </div>
      </aside>

      {/* ── Unified ChatGPT-Style Main Workspace ── */}
      <main
        className="main"
        onDrop={handleDrop}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
      >
        {dragOver && (
          <div className="drag-overlay">
            <div className="drag-overlay-card">
              <Upload size={40} />
              <h3>Drop document to attach</h3>
              <p>PDF, DOCX, or TXT (max 5 MB, up to 20 pages)</p>
            </div>
          </div>
        )}

        <header className="topbar">
          <div className="topbar-left">
            <span className="session-pill">
              <MessageSquare size={14} />
              <span>Protected Chat &amp; Document Analysis</span>
              <span className="session-divider">|</span>
              <strong>{activeSession}</strong>
            </span>
          </div>

          <div className="health-group">
            <span className={`health-pill ${healthStatus}`}>
              {healthStatus === 'ok' ? (
                <CheckCircle2 size={14} />
              ) : (
                <AlertTriangle size={14} />
              )}
              {healthError
                ? 'Gateway Offline'
                : `${health?.status || '...'} | ${health?.ollama_model || ''}`}
            </span>
            <button
              className="icon-btn"
              type="button"
              onClick={refreshHealth}
              title="Refresh gateway health"
            >
              <RefreshCw size={14} />
            </button>
          </div>
        </header>

        {toast.text && (
          <div className={`toast toast-${toast.type}`}>
            <span>{toast.text}</span>
            <button
              className="icon-btn"
              type="button"
              onClick={() => setToast({ text: '', type: '' })}
            >
              <X size={12} />
            </button>
          </div>
        )}

        <div className="messages">
          <div className="chat-lane">
            {activeMessages.length === 0 && (
              <div className="empty-state">
                <div className="empty-badge">
                  <Sparkles size={20} />
                </div>
                <h2>How can I help you securely?</h2>
                <p>
                  Send a message or attach a PDF, DOCX, or TXT file (drag &amp; drop or
                  click <Paperclip size={13} style={{ verticalAlign: 'middle' }} />).
                  Sensitive info is masked locally before reaching the LLM and restored
                  only in your reply.
                </p>
                <div className="starter-grid">
                  {PRESET_PROMPTS.slice(0, 3).map((p) => (
                    <button
                      key={p.title}
                      type="button"
                      className="starter-card"
                      onClick={() => void sendMessageOrDocument(p.text)}
                    >
                      <span className="starter-title">{p.title}</span>
                      <span className="starter-desc">{p.text}</span>
                    </button>
                  ))}
                  <button
                    type="button"
                    className="starter-card upload-starter"
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <span className="starter-title">Upload &amp; Analyze a Document</span>
                    <span className="starter-desc">
                      Attach a PDF, DOCX, or TXT with an optional question — masks all
                      PII before sending to the LLM.
                    </span>
                  </button>
                </div>
              </div>
            )}

            {activeMessages.map((m) => (
              <div key={m.id} className={`msg-row ${m.role}`}>
                <div className="msg-header">
                  <div className={`avatar avatar-${m.role}`}>
                    {m.role === 'user' ? 'You' : m.role === 'blocked' ? '!' : 'LG'}
                  </div>
                  <span className="msg-role">
                    {m.role === 'user'
                      ? 'You'
                      : m.role === 'blocked'
                        ? 'Policy Engine'
                        : m.role === 'error'
                          ? 'Gateway Error'
                          : 'LLMGuard'}
                  </span>
                </div>

                {m.role === 'user' ? (
                  <div className="user-content">
                    {m.attachment && (
                      <div className="user-file-pill">
                        <FileText size={15} />
                        <span>{m.attachment.name}</span>
                        <span className="file-size">
                          {formatFileSize(m.attachment.size)}
                        </span>
                      </div>
                    )}
                    {m.text && <div className="bubble">{m.text}</div>}
                  </div>
                ) : (
                  <div className="bubble">{m.text}</div>
                )}

                {m.role === 'assistant' && (
                  <div className="assistant-footer">
                    <div className="meta-row">
                      <span
                        className={`meta-badge ${m.piiDetected ? 'protected' : ''}`}
                      >
                        <ShieldCheck size={12} />
                        {m.piiDetected
                          ? `${m.entitiesFound} entities protected`
                          : 'No PII detected'}
                      </span>

                      {m.entityTypes &&
                        Object.entries(m.entityTypes).map(([type, count]) => (
                          <span
                            key={type}
                            className="meta-badge entity-badge"
                            style={{
                              borderColor: entityColor(type) + '55',
                              color: entityColor(type),
                            }}
                          >
                            {type.replace(/_/g, ' ')} ×{count}
                          </span>
                        ))}

                      {m.docInfo && (
                        <>
                          <button
                            type="button"
                            className="meta-action-btn"
                            onClick={() =>
                              void handleOpenPreview(
                                m.docInfo.docId,
                                m.docInfo.filename
                              )
                            }
                          >
                            <Eye size={12} />
                            Preview Sanitized
                          </button>
                          <a
                            className="meta-action-btn"
                            href={m.docInfo.downloadUrl}
                            download
                          >
                            <Download size={12} />
                            Download
                          </a>
                        </>
                      )}

                      <span className="meta-badge">
                        <Clock size={12} />
                        {m.processingTimeMs}ms
                      </span>

                      {(m.sanitizedPrompt || m.sanitizedDocument) && (
                        <button
                          type="button"
                          className="trace-toggle"
                          onClick={() => toggleTrace(m.id)}
                        >
                          {expandedTraces[m.id] ? (
                            <>
                              Hide what the LLM saw <ChevronUp size={12} />
                            </>
                          ) : (
                            <>
                              What the LLM saw <ChevronDown size={12} />
                            </>
                          )}
                        </button>
                      )}
                    </div>

                    {expandedTraces[m.id] && (
                      <div className="trace-stack">
                        {m.sanitizedPrompt && (
                          <div className="trace-box">
                            <div className="trace-label">
                              <MessageSquare size={11} />
                              <span>
                                From Your Chat Message (sent to{' '}
                                {health?.ollama_model || 'LLM'})
                              </span>
                            </div>
                            <div className="trace-content">
                              {renderHighlightedText(m.sanitizedPrompt)}
                            </div>
                          </div>
                        )}

                        {m.sanitizedDocument && (
                          <div className="trace-box">
                            <div className="trace-label">
                              <FileText size={11} />
                              <span>
                                From Uploaded Document — {m.docInfo?.filename} (
                                {m.docInfo?.docEntities} entities masked)
                              </span>
                            </div>
                            <div className="trace-content trace-doc-scroll">
                              {renderHighlightedText(m.sanitizedDocument)}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {m.role === 'blocked' && (
                  <div className="meta-row">
                    <span className="meta-badge blocked">
                      <ShieldAlert size={12} />
                      Blocked by Privacy Policy (403)
                    </span>
                  </div>
                )}
              </div>
            ))}

            {sending && (
              <div className="msg-row assistant">
                <div className="msg-header">
                  <div className="avatar avatar-assistant">LG</div>
                  <span className="msg-role">LLMGuard</span>
                </div>
                <div className="bubble typing-indicator">
                  <span className="dot" />
                  <span className="dot" />
                  <span className="dot" />
                </div>
              </div>
            )}

            <div ref={endRef} />
          </div>
        </div>

        {/* ── ChatGPT-Style Composer with Inline File Chip ── */}
        <div className="composer-wrap">
          <input
            ref={fileInputRef}
            type="file"
            accept=".pdf,.docx,.doc,.txt"
            onChange={handleFileSelect}
            style={{ display: 'none' }}
          />

          <form className="composer-card" onSubmit={handleSend}>
            {attachedFile && (
              <div className="composer-attachment">
                <div className="attached-chip">
                  <FileText size={15} />
                  <span className="attached-name">{attachedFile.name}</span>
                  <span className="attached-size">
                    {formatFileSize(attachedFile.size)}
                  </span>
                  <button
                    type="button"
                    className="remove-file-btn"
                    title="Remove attachment"
                    onClick={() => setAttachedFile(null)}
                  >
                    <X size={13} />
                  </button>
                </div>
              </div>
            )}

            <div className="composer-row">
              <button
                type="button"
                className={`attach-btn ${attachedFile ? 'has-file' : ''}`}
                title="Attach PDF, DOCX, or TXT"
                onClick={() => fileInputRef.current?.click()}
              >
                <Paperclip size={18} />
              </button>

              <textarea
                rows={1}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder={
                  attachedFile
                    ? 'Optional: ask a question about this document (or press Send to summarize)...'
                    : 'Message LLMGuard or attach a document — PII is masked automatically...'
                }
              />

              <button
                className="send-btn"
                type="submit"
                disabled={sending || (!input.trim() && !attachedFile)}
              >
                <Send size={16} />
              </button>
            </div>
          </form>

          <div className="composer-hint">
            Drag &amp; drop or click 📎 to attach PDF, DOCX, or TXT (≤ 5 MB). PII is masked locally before reaching the LLM.
          </div>
        </div>

        {previewModal && (
          <div
            className="preview-modal-overlay"
            onClick={() => setPreviewModal(null)}
          >
            <div className="preview-modal" onClick={(e) => e.stopPropagation()}>
              <div className="preview-modal-header">
                <h3>
                  <FileText size={18} />
                  Sanitized Document — {previewModal.filename}
                </h3>
                <button
                  className="icon-btn"
                  type="button"
                  onClick={() => setPreviewModal(null)}
                >
                  <X size={16} />
                </button>
              </div>
              <pre className="preview-modal-body">
                {renderHighlightedText(previewModal.text)}
              </pre>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
