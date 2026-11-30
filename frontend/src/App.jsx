import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Download,
  Edit2,
  Eye,
  FileText,
  LogOut,
  Menu,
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
  ChatLimitError,
  MessageLimitError,
  getDocumentPreview,
  getDownloadUrl,
  sendChat,
  uploadDocument,
  fetchConversations,
  fetchConversation,
  renameConversation,
  deleteConversation,
} from './api';
import { useAuthContext } from './auth/useAuth';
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

function formatRelativeTime(dateString) {
  if (!dateString) return '';
  const date = new Date(dateString.endsWith('Z') ? dateString : dateString + 'Z');
  const now = new Date();
  const diffSec = Math.floor((now - date) / 1000);
  if (diffSec < 60) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays === 1) return 'Yesterday';
  if (diffDays < 7) return `${diffDays}d ago`;
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export default function App() {
  const { user, logout } = useAuthContext();

  const [conversations, setConversations] = useState([]);
  const [activeConversationId, setActiveConversationId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [usage, setUsage] = useState({ count: 0, limit: 20 });
  const [chatLimitModal, setChatLimitModal] = useState({ open: false, pendingAction: null });
  const [isChatFull, setIsChatFull] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [editingTitle, setEditingTitle] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [mobileUserMenuOpen, setMobileUserMenuOpen] = useState(false);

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
  const textareaRef = useRef(null);
  const activeConversationIdRef = useRef(null);

  useEffect(() => {
    activeConversationIdRef.current = activeConversationId;
  }, [activeConversationId]);

  const showToast = useCallback((text, type = 'info') => {
    setToast({ text, type });
    setTimeout(() => setToast({ text: '', type: '' }), 5000);
  }, []);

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

  const loadConversations = useCallback(async () => {
    try {
      const data = await fetchConversations();
      setConversations(data.conversations || []);
      if (data.usage) {
        setUsage(data.usage);
      }
    } catch {
      // Ignore if auth is still bootstrapping
    }
  }, []);

  // Poll health and load conversations on mount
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

  // Reload conversations when user session changes
  useEffect(() => {
    setConversations([]);
    setMessages([]);
    setActiveConversationId(null);
    setIsChatFull(false);
    loadConversations();
  }, [user?.id, loadConversations]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, sending]);

  const toggleTrace = (id) => {
    setExpandedTraces((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleNewChat = () => {
    activeConversationIdRef.current = null;
    setActiveConversationId(null);
    setMessages([]);
    setInput('');
    setAttachedFile(null);
    setExpandedTraces({});
    setIsChatFull(false);
    setConfirmDeleteId(null);
    setEditingId(null);
    setMobileMenuOpen(false);
    textareaRef.current?.focus();
  };

  const handleSelectConversation = async (convId) => {
    if (convId === activeConversationIdRef.current) return;
    activeConversationIdRef.current = convId;
    setActiveConversationId(convId);
    setAttachedFile(null);
    setExpandedTraces({});
    setIsChatFull(false);
    setConfirmDeleteId(null);
    setEditingId(null);
    setMobileMenuOpen(false);

    try {
      const data = await fetchConversation(convId);
      const msgs = (data.messages || []).map((m) => ({
        id: m.id || crypto.randomUUID(),
        role: m.role,
        text: m.content,
        sanitizedPrompt: m.sanitized_content,
        sanitizedDocument: null,
        piiDetected: Boolean(m.sanitized_content && m.sanitized_content !== m.content),
        entitiesFound: 0,
        processingTimeMs: null,
      }));
      setMessages(msgs);
      if (msgs.length >= 100) {
        setIsChatFull(true);
      }
    } catch (err) {
      showToast(err.message || 'Failed to load conversation messages', 'error');
    }
  };

  const handleStartRename = (conv, e) => {
    e.stopPropagation();
    setEditingId(conv.id);
    setEditingTitle(conv.title);
  };

  const handleSaveRename = async (convId) => {
    if (!editingTitle.trim()) {
      setEditingId(null);
      return;
    }
    try {
      const updated = await renameConversation(convId, editingTitle.trim());
      setConversations((prev) =>
        prev.map((c) => (c.id === convId ? { ...c, title: updated.title } : c))
      );
    } catch (err) {
      showToast(err.message || 'Failed to rename chat', 'error');
    } finally {
      setEditingId(null);
    }
  };

  const handleDeleteConversation = async (convId, e) => {
    if (e) e.stopPropagation();
    try {
      await deleteConversation(convId);
      setConversations((prev) => prev.filter((c) => c.id !== convId));
      setUsage((prev) => ({ ...prev, count: Math.max(0, prev.count - 1) }));
      if (activeConversationId === convId) {
        handleNewChat();
      }
      showToast('Conversation deleted', 'info');
    } catch (err) {
      showToast(err.message || 'Failed to delete chat', 'error');
    } finally {
      setConfirmDeleteId(null);
    }
  };

  const oldestConversation =
    conversations.length > 0
      ? [...conversations].sort(
          (a, b) => new Date(a.created_at) - new Date(b.created_at)
        )[0]
      : null;

  const handleModalDeleteChat = async (convId) => {
    try {
      await deleteConversation(convId);
      setConversations((prev) => prev.filter((c) => c.id !== convId));
      setUsage((prev) => ({ ...prev, count: Math.max(0, prev.count - 1) }));
      if (activeConversationId === convId) {
        handleNewChat();
      }
      const pending = chatLimitModal.pendingAction;
      setChatLimitModal({ open: false, pendingAction: null });
      if (pending) {
        await pending();
      }
    } catch (err) {
      showToast(err.message || 'Failed to delete chat', 'error');
    }
  };

  const handleDeleteOldestAndContinue = async () => {
    if (!oldestConversation) return;
    await handleModalDeleteChat(oldestConversation.id);
  };

  const handleWipeSession = async () => {
    setWiping(true);
    const sessionToWipe = activeConversationId || 's1';
    try {
      const res = await deleteSession(sessionToWipe);
      setMessages([]);
      setAttachedFile(null);
      showToast(
        `Cleared session: ${res.mappings_deleted} vault mapping(s) deleted.`,
        'success'
      );
    } catch (err) {
      showToast(err.message || 'Could not clear session.', 'error');
    } finally {
      setWiping(false);
    }
  };

  const handleLogout = async () => {
    setConversations([]);
    setMessages([]);
    setActiveConversationId(null);
    setInput('');
    setAttachedFile(null);
    setIsChatFull(false);
    await logout();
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

  const sendMessageOrDocument = async (overrideText = null, overrideFile = null) => {
    const trimmed = (overrideText !== null ? overrideText : input).trim();
    const fileToSend = overrideText !== null ? overrideFile : attachedFile;

    if ((!trimmed && !fileToSend) || sending || isChatFull) return;

    setInput('');
    setAttachedFile(null);

    const userMsgId = crypto.randomUUID();
    setMessages((prev) => [
      ...prev,
      {
        id: userMsgId,
        role: 'user',
        text: trimmed,
        attachment: fileToSend
          ? { name: fileToSend.name, size: fileToSend.size }
          : null,
      },
    ]);

    setSending(true);
    try {
      if (fileToSend) {
        const sessionId = activeConversationId || crypto.randomUUID();
        const data = await uploadDocument(sessionId, fileToSend, trimmed, true);
        const totalEntities = data.entities_found + (data.question_entities_found || 0);
        const combinedCounts = mergeEntityCounts(
          data.entity_counts,
          data.question_entity_counts
        );

        setMessages((prev) => [
          ...prev,
          {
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
          },
        ]);
      } else {
        const currentConvId = activeConversationIdRef.current;
        const sessionId = currentConvId || crypto.randomUUID();
        const data = await sendChat(sessionId, trimmed, currentConvId);

        if (data.conversation_id && !currentConvId) {
          activeConversationIdRef.current = data.conversation_id;
          setActiveConversationId(data.conversation_id);
          const autoTitle = (data.sanitized_prompt || trimmed).slice(0, 40).trim() || 'New chat';
          const newConv = {
            id: data.conversation_id,
            title: autoTitle,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          };
          setConversations((prev) => [newConv, ...prev.filter((c) => c.id !== data.conversation_id)]);
          setUsage((prev) => ({ ...prev, count: prev.count + 1 }));
        } else if (data.conversation_id) {
          setConversations((prev) =>
            prev.map((c) =>
              c.id === data.conversation_id
                ? { ...c, updated_at: new Date().toISOString() }
                : c
            )
          );
        }

        setMessages((prev) => [
          ...prev,
          {
            id: crypto.randomUUID(),
            role: 'assistant',
            text: data.reply,
            sanitizedPrompt: data.sanitized_prompt,
            piiDetected: data.pii_detected,
            entitiesFound: data.entities_found,
            entityTypes: data.entity_types || {},
            processingTimeMs: data.processing_time_ms,
          },
        ]);
      }
    } catch (err) {
      if (err instanceof ChatLimitError || err?.code === 'CHAT_LIMIT_REACHED') {
        // Remove locally appended user message and open limit modal
        setMessages((prev) => prev.filter((m) => m.id !== userMsgId));
        setInput(trimmed);
        setAttachedFile(fileToSend);
        if (err.limit) {
          setUsage((prev) => ({ ...prev, limit: err.limit }));
        }
        setChatLimitModal({
          open: true,
          pendingAction: async () => {
            await sendMessageOrDocument(trimmed, fileToSend);
          },
        });
      } else if (err instanceof MessageLimitError || err?.code === 'MESSAGE_LIMIT_REACHED') {
        setMessages((prev) => prev.filter((m) => m.id !== userMsgId));
        setInput(trimmed);
        setAttachedFile(fileToSend);
        setIsChatFull(true);
        showToast('This chat is full. Start a new one.', 'error');
      } else if (err instanceof GatewayError && err.code === 'POLICY_BLOCKED') {
        setMessages((prev) => [
          ...prev,
          {
            id: crypto.randomUUID(),
            role: 'blocked',
            text: err.message,
          },
        ]);
      } else {
        setMessages((prev) => [
          ...prev,
          {
            id: crypto.randomUUID(),
            role: 'error',
            text: err.message || 'Failed to reach LLMGuard gateway.',
          },
        ]);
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

  const userDisplayName = user?.name || user?.email?.split('@')[0] || 'Developer';
  const userInitial = userDisplayName.charAt(0).toUpperCase();
  const activeChat = conversations.find((c) => c.id === activeConversationId);
  const activeTitle = activeChat ? activeChat.title : 'New Chat';

  return (
    <div className="layout">
      {/* ── Mobile Backdrop ── */}
      {mobileMenuOpen && (
        <div
          className="sidebar-backdrop"
          onClick={() => setMobileMenuOpen(false)}
        />
      )}

      {/* ── Sidebar ── */}
      <aside className={`sidebar ${mobileMenuOpen ? 'mobile-open' : ''}`}>
        <div className="brand">
          <div className="brand-icon">
            <Shield size={19} />
          </div>
          <div>
            <h1>LLMGuard</h1>
            <p>Privacy-Aware LLM Gateway</p>
          </div>
        </div>

        {/* 1) New chat button */}
        <button
          className="new-chat-btn"
          type="button"
          onClick={handleNewChat}
        >
          <Plus size={16} />
          <span>New chat</span>
        </button>

        {/* Scrollable middle section: Recent chats, upload, presets, wipe */}
        <div className="sidebar-scrollable">
          {/* 2) Conversation list */}
        <div className="conversations-section">
          <div className="section-header">
            <span>Recent Chats</span>
            {/* 3) Usage indicator */}
            <span className="usage-indicator">
              {usage.count} / {usage.limit} chats
            </span>
          </div>

          <div className="conversations-scroll">
            {conversations.length === 0 ? (
              <div style={{ padding: '12px 6px', fontSize: '0.75rem', color: 'var(--muted)' }}>
                No saved chats yet.
              </div>
            ) : (
              conversations.map((c) => {
                const isActive = c.id === activeConversationId;
                const isEditing = c.id === editingId;
                const isConfirming = c.id === confirmDeleteId;

                return (
                  <div
                    key={c.id}
                    className={`conversation-item ${isActive ? 'active' : ''}`}
                    onClick={() => handleSelectConversation(c.id)}
                  >
                    <div className="conversation-info">
                      {isEditing ? (
                        <input
                          className="inline-rename-input"
                          value={editingTitle}
                          autoFocus
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => setEditingTitle(e.target.value)}
                          onBlur={() => handleSaveRename(c.id)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') handleSaveRename(c.id);
                            if (e.key === 'Escape') setEditingId(null);
                          }}
                        />
                      ) : (
                        <span
                          className="conversation-title"
                          onDoubleClick={(e) => handleStartRename(c, e)}
                          title={`${c.title} (Double-click to rename)`}
                        >
                          {c.title}
                        </span>
                      )}
                      <span className="conversation-time">
                        {formatRelativeTime(c.updated_at || c.created_at)}
                      </span>
                    </div>

                    <div className="conversation-actions" onClick={(e) => e.stopPropagation()}>
                      {isConfirming ? (
                        <div className="confirm-delete-inline">
                          <span>Delete?</span>
                          <button
                            type="button"
                            className="confirm-btn-yes"
                            onClick={(e) => handleDeleteConversation(c.id, e)}
                          >
                            Yes
                          </button>
                          <button
                            type="button"
                            className="confirm-btn-no"
                            onClick={(e) => {
                              e.stopPropagation();
                              setConfirmDeleteId(null);
                            }}
                          >
                            No
                          </button>
                        </div>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="conv-action-btn"
                            title="Rename"
                            onClick={(e) => handleStartRename(c, e)}
                          >
                            <Edit2 size={12} />
                          </button>
                          <button
                            type="button"
                            className="conv-action-btn delete-hover"
                            title="Delete"
                            onClick={(e) => {
                              e.stopPropagation();
                              setConfirmDeleteId(c.id);
                            }}
                          >
                            <Trash2 size={12} />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Document Upload */}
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

        {/* 4) Demo Presets (below history list) */}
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
                onClick={() => {
                  setInput(preset.text);
                  setMobileMenuOpen(false);
                }}
              >
                <span className={`preset-title ${preset.danger ? 'danger' : ''}`}>
                  {preset.title}
                </span>
                <span className="preset-text">{preset.text}</span>
              </button>
            ))}
          </div>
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

        {/* 5) User Footer pinned to bottom */}
        <div className="sidebar-user-footer">
          <div className="sidebar-user-profile" title={user?.email ? `Signed in as ${user.email}` : ''}>
            <div className="sidebar-user-avatar">
              {user?.picture ? (
                <img src={user.picture} alt={userDisplayName} referrerPolicy="no-referrer" />
              ) : (
                userInitial
              )}
            </div>
            <span className="sidebar-user-email">{user?.email || userDisplayName}</span>
          </div>
          <button
            type="button"
            className="sidebar-signout-btn"
            onClick={handleLogout}
            title="Sign out of LLMGuard"
          >
            <LogOut size={13} />
            <span>Sign out</span>
          </button>
        </div>
      </aside>

      {/* ── Main Workspace ── */}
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
          <div className="topbar-left" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <button
              className="icon-btn mobile-menu-btn"
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              title="Open menu"
            >
              <Menu size={16} />
            </button>
            <span className="session-pill">
              <MessageSquare size={14} />
              <span>Protected Chat</span>
              <span className="session-divider">|</span>
              <strong style={{ maxWidth: '240px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {activeTitle}
              </strong>
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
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

            {/* Mobile User Avatar & Dropdown (under 768px) */}
            <div className="mobile-user-avatar-wrapper">
              <button
                type="button"
                className="mobile-user-avatar"
                onClick={() => setMobileUserMenuOpen((prev) => !prev)}
                title={user?.email || 'User menu'}
              >
                {user?.picture ? (
                  <img src={user.picture} alt={userDisplayName} referrerPolicy="no-referrer" />
                ) : (
                  userInitial
                )}
              </button>
              {mobileUserMenuOpen && (
                <div className="mobile-user-dropdown">
                  <div className="mobile-dropdown-email">{user?.email || userDisplayName}</div>
                  <button
                    type="button"
                    className="mobile-dropdown-signout"
                    onClick={() => {
                      setMobileUserMenuOpen(false);
                      handleLogout();
                    }}
                  >
                    <LogOut size={13} />
                    <span>Sign out</span>
                  </button>
                </div>
              )}
            </div>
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
            {messages.length === 0 && (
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

            {messages.map((m) => (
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

                      {m.processingTimeMs !== null && (
                        <span className="meta-badge">
                          <Clock size={12} />
                          {m.processingTimeMs}ms
                        </span>
                      )}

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

        {/* ── Composer with Chat Full Banner ── */}
        <div className="composer-wrap">
          <input
            ref={fileInputRef}
            type="file"
            accept=".pdf,.docx,.doc,.txt"
            onChange={handleFileSelect}
            style={{ display: 'none' }}
          />

          {isChatFull && (
            <div className="chat-full-banner">
              <div className="chat-full-banner-text">
                <AlertTriangle size={16} />
                <strong>This chat is full. Start a new one.</strong>
              </div>
              <button
                type="button"
                className="chat-full-new-btn"
                onClick={handleNewChat}
              >
                <Plus size={13} />
                <span>New chat</span>
              </button>
            </div>
          )}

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
                disabled={isChatFull}
                onClick={() => fileInputRef.current?.click()}
              >
                <Paperclip size={18} />
              </button>

              <textarea
                ref={textareaRef}
                rows={1}
                value={input}
                disabled={isChatFull}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder={
                  isChatFull
                    ? 'This chat is full. Start a new one.'
                    : attachedFile
                      ? 'Optional: ask a question about this document (or press Send to summarize)...'
                      : 'Message LLMGuard or attach a document — PII is masked automatically...'
                }
              />

              <button
                className="send-btn"
                type="submit"
                disabled={sending || isChatFull || (!input.trim() && !attachedFile)}
              >
                <Send size={16} />
              </button>
            </div>
          </form>

          <div className="composer-hint">
            Drag &amp; drop or click 📎 to attach PDF, DOCX, or TXT (≤ 5 MB). PII is masked locally before reaching the LLM.
          </div>
        </div>

        {/* ── Document Preview Modal ── */}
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

        {/* ── Chat Limit Modal (Task 2) ── */}
        {chatLimitModal.open && (
          <div
            className="limit-modal-overlay"
            onClick={() => setChatLimitModal({ open: false, pendingAction: null })}
          >
            <div className="limit-modal" onClick={(e) => e.stopPropagation()}>
              <div className="limit-modal-header">
                <div>
                  <h3>
                    <AlertTriangle size={18} />
                    You've reached the limit of {usage.limit} chats
                  </h3>
                  <p>Delete a chat to continue. Deleted chats can't be recovered.</p>
                </div>
                <button
                  className="icon-btn"
                  type="button"
                  onClick={() => setChatLimitModal({ open: false, pendingAction: null })}
                >
                  <X size={14} />
                </button>
              </div>

              <div className="limit-modal-chats">
                {conversations.map((c) => {
                  const isOldest = oldestConversation && oldestConversation.id === c.id;
                  return (
                    <div
                      key={c.id}
                      className={`modal-chat-row ${isOldest ? 'oldest' : ''}`}
                    >
                      <span className="modal-chat-title" title={c.title}>
                        {c.title}
                      </span>
                      {isOldest && <span className="oldest-badge">Oldest</span>}
                      <button
                        type="button"
                        className="modal-chat-delete-btn"
                        title="Delete this chat"
                        onClick={() => handleModalDeleteChat(c.id)}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  );
                })}
              </div>

              <div className="limit-modal-actions">
                <button
                  type="button"
                  className="btn-cancel"
                  onClick={() => setChatLimitModal({ open: false, pendingAction: null })}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn-delete-oldest"
                  onClick={handleDeleteOldestAndContinue}
                >
                  Delete oldest and continue
                </button>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
