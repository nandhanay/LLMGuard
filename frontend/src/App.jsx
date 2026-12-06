import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  ArrowUp,
  ChevronDown,
  ChevronUp,
  Download,
  Edit2,
  Eye,
  FileText,
  LogOut,
  Menu,
  MoreHorizontal,
  PanelLeft,
  Paperclip,
  Pause,
  Plus,
  RefreshCw,
  ShieldAlert,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  askUploadedDocument,
  ChatLimitError,
  deleteConversation,
  deleteSession,
  fetchConversation,
  fetchConversations,
  fetchHealth,
  GatewayError,
  getDocumentPreview,
  getDownloadUrl,
  MessageLimitError,
  renameConversation,
  sendChat,
  uploadDocument,
} from './api';
import { useAuthContext } from './auth/useAuth';
import AuditDashboard from './components/AuditDashboard';
import Logo from './components/Logo';
import { getStoredTheme, setStoredTheme } from './styles/theme';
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

function renderInlineCode(text) {
  const parts = text.split(/(`[^`\n]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('`') && part.endsWith('`') && part.length >= 2) {
      return <code key={idx}>{part.slice(1, -1)}</code>;
    }
    return part;
  });
}

function renderTextBlocks(text, keyPrefix) {
  const blocks = text.split(/\n{2,}/);
  return blocks.map((block, bIdx) => {
    const trimmed = block.trim();
    if (!trimmed) return null;
    const lines = trimmed.split('\n');
    const isUnordered = lines.every((l) => /^\s*[-*]\s+/.test(l));
    const isOrdered = lines.every((l) => /^\s*\d+\.\s+/.test(l));

    if (isUnordered) {
      return (
        <ul key={`${keyPrefix}-ul-${bIdx}`}>
          {lines.map((line, lIdx) => (
            <li key={lIdx}>{renderInlineCode(line.replace(/^\s*[-*]\s+/, ''))}</li>
          ))}
        </ul>
      );
    }

    if (isOrdered) {
      return (
        <ol key={`${keyPrefix}-ol-${bIdx}`}>
          {lines.map((line, lIdx) => (
            <li key={lIdx}>{renderInlineCode(line.replace(/^\s*\d+\.\s+/, ''))}</li>
          ))}
        </ol>
      );
    }

    return (
      <p key={`${keyPrefix}-p-${bIdx}`}>
        {lines.map((line, lIdx) => (
          <span key={lIdx}>
            {renderInlineCode(line)}
            {lIdx < lines.length - 1 && <br />}
          </span>
        ))}
      </p>
    );
  });
}

function renderFormattedMessage(text) {
  if (!text) return null;
  const segments = text.split(/(```[\s\S]*?```)/g);
  return segments.map((seg, idx) => {
    if (seg.startsWith('```') && seg.endsWith('```') && seg.length >= 6) {
      const inner = seg.slice(3, -3).replace(/^[a-zA-Z0-9_-]+\n/, '');
      return (
        <pre key={`code-${idx}`}>
          <code>{inner}</code>
        </pre>
      );
    }
    return renderTextBlocks(seg, `seg-${idx}`);
  });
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

function getFocusableElements(container) {
  if (!container) return [];
  return Array.from(
    container.querySelectorAll(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )
  );
}

export default function App() {
  const { user, logout } = useAuthContext();

  const [activeTab, setActiveTab] = useState('chat');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [demoPromptsOpen, setDemoPromptsOpen] = useState(false);
  const [footerMenuOpen, setFooterMenuOpen] = useState(false);
  const [theme, setTheme] = useState(() => getStoredTheme());

  const [conversations, setConversations] = useState([]);
  const [loadingConversations, setLoadingConversations] = useState(true);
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

  // Dedicated Documents tab state
  const [docUploading, setDocUploading] = useState(false);
  const [docResult, setDocResult] = useState(null);
  const [docError, setDocError] = useState('');
  const [docDropActive, setDocDropActive] = useState(false);
  const [docAskOpen, setDocAskOpen] = useState(false);
  const [docQuestion, setDocQuestion] = useState('');
  const [docAsking, setDocAsking] = useState(false);
  const [docAnswer, setDocAnswer] = useState(null);

  const endRef = useRef(null);
  const fileInputRef = useRef(null);
  const docFileInputRef = useRef(null);
  const docAskInputRef = useRef(null);
  const textareaRef = useRef(null);
  const activeConversationIdRef = useRef(null);
  const footerRef = useRef(null);
  const mobileAvatarRef = useRef(null);
  const previewModalRef = useRef(null);
  const limitModalRef = useRef(null);
  const abortControllerRef = useRef(null);
  const pauseReasonRef = useRef(null);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    activeConversationIdRef.current = activeConversationId;
  }, [activeConversationId]);

  // Auto-grow composer textarea up to ~8 lines (192px)
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 192)}px`;
  }, [input]);

  // Close footer / mobile dropdowns on outside click
  useEffect(() => {
    const handleOutsideClick = (e) => {
      if (footerMenuOpen && footerRef.current && !footerRef.current.contains(e.target)) {
        setFooterMenuOpen(false);
      }
      if (
        mobileUserMenuOpen &&
        mobileAvatarRef.current &&
        !mobileAvatarRef.current.contains(e.target)
      ) {
        setMobileUserMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, [footerMenuOpen, mobileUserMenuOpen]);

  // Escape & focus trap for open dialogs / drawers
  useEffect(() => {
    const activeDialog = previewModal
      ? previewModalRef.current
      : chatLimitModal.open
        ? limitModalRef.current
        : null;

    if (!activeDialog && !mobileMenuOpen && !footerMenuOpen && !mobileUserMenuOpen) {
      return undefined;
    }

    const previousFocus = document.activeElement;
    if (activeDialog) {
      const focusables = getFocusableElements(activeDialog);
      if (focusables.length > 0) {
        focusables[0].focus();
      }
    }

    const handleKey = (e) => {
      if (e.key === 'Escape') {
        if (previewModal) {
          setPreviewModal(null);
        } else if (chatLimitModal.open) {
          setChatLimitModal({ open: false, pendingAction: null });
        } else if (footerMenuOpen) {
          setFooterMenuOpen(false);
        } else if (mobileUserMenuOpen) {
          setMobileUserMenuOpen(false);
        } else if (mobileMenuOpen) {
          setMobileMenuOpen(false);
        }
        return;
      }

      if (e.key === 'Tab' && activeDialog) {
        const focusables = getFocusableElements(activeDialog);
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('keydown', handleKey);
      if (activeDialog && previousFocus && typeof previousFocus.focus === 'function') {
        previousFocus.focus();
      }
    };
  }, [previewModal, chatLimitModal.open, mobileMenuOpen, footerMenuOpen, mobileUserMenuOpen]);

  const handleThemeChange = (nextTheme) => {
    setTheme(setStoredTheme(nextTheme));
  };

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
    setLoadingConversations(true);
    try {
      const data = await fetchConversations();
      setConversations(data.conversations || []);
      if (data.usage) {
        setUsage(data.usage);
      }
    } catch {
      // Ignore if auth is still bootstrapping
    } finally {
      setLoadingConversations(false);
    }
  }, []);

  // Poll health on mount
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

  const abortInFlight = useCallback((reason = 'navigation') => {
    if (abortControllerRef.current) {
      pauseReasonRef.current = reason;
      abortControllerRef.current.abort();
    }
  }, []);

  const handlePauseResponse = useCallback(() => {
    abortInFlight('user');
  }, [abortInFlight]);

  const handleNewChat = () => {
    abortInFlight('navigation');
    activeConversationIdRef.current = null;
    setActiveConversationId(null);
    setActiveTab('chat');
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
    setActiveTab('chat');
    setMobileMenuOpen(false);
    if (convId === activeConversationIdRef.current) return;
    abortInFlight('navigation');
    activeConversationIdRef.current = convId;
    setActiveConversationId(convId);
    setAttachedFile(null);
    setExpandedTraces({});
    setIsChatFull(false);
    setConfirmDeleteId(null);
    setEditingId(null);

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
    abortInFlight('navigation');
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
    abortInFlight('navigation');
    setFooterMenuOpen(false);
    setMobileUserMenuOpen(false);
    setConversations([]);
    setMessages([]);
    setActiveConversationId(null);
    setInput('');
    setAttachedFile(null);
    setIsChatFull(false);
    await logout();
  };

  const validateFile = useCallback(
    (file) => {
      if (!file) return false;
      const ext = file.name.split('.').pop()?.toLowerCase();
      if (!['pdf', 'docx', 'doc', 'txt'].includes(ext)) {
        showToast(`Unsupported file type: .${ext}. Use PDF, DOCX, or TXT.`, 'error');
        return false;
      }
      if (file.size > 5 * 1024 * 1024) {
        showToast('File too large. Maximum size is 5 MB.', 'error');
        return false;
      }
      return true;
    },
    [showToast]
  );

  const validateAndAttachFile = useCallback(
    (file) => {
      if (validateFile(file)) {
        setAttachedFile(file);
      }
    },
    [validateFile]
  );

  const handleFileSelect = (e) => {
    const file = e.target.files?.[0];
    if (file) validateAndAttachFile(file);
    e.target.value = '';
  };

  const handleUploadInDocsTab = useCallback(
    async (file) => {
      if (!validateFile(file)) return;
      setDocUploading(true);
      setDocError('');
      setDocAnswer(null);
      setDocAskOpen(false);
      setDocQuestion('');
      try {
        const sessionId = activeConversationIdRef.current || crypto.randomUUID();
        const data = await uploadDocument(sessionId, file, '', false);
        setDocResult(data);
      } catch (err) {
        setDocError(err.message || 'Failed to process document.');
      } finally {
        setDocUploading(false);
      }
    },
    [validateFile]
  );

  const handleDocTabFileSelect = (e) => {
    const file = e.target.files?.[0];
    if (file) void handleUploadInDocsTab(file);
    e.target.value = '';
  };

  const handleAskDocument = async (e) => {
    e.preventDefault();
    const q = docQuestion.trim();
    if (!q || !docResult?.doc_id || docAsking) return;
    setDocAsking(true);
    setDocError('');
    try {
      const res = await askUploadedDocument(docResult.doc_id, q);
      setDocAnswer({
        question: q,
        answer: res.answer,
        processingTimeMs: res.processing_time_ms,
      });
    } catch (err) {
      setDocError(err.message || 'Failed to answer question about this document.');
    } finally {
      setDocAsking(false);
    }
  };

  const handleDrop = useCallback(
    (e) => {
      e.preventDefault();
      setDragOver(false);
      const file = e.dataTransfer?.files?.[0];
      if (!file) return;
      if (activeTab === 'documents') {
        void handleUploadInDocsTab(file);
      } else {
        validateAndAttachFile(file);
      }
    },
    [activeTab, handleUploadInDocsTab, validateAndAttachFile]
  );

  const handleDragOver = (e) => {
    e.preventDefault();
    if (activeTab === 'chat') {
      setDragOver(true);
    }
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

    abortInFlight('navigation');
    pauseReasonRef.current = null;
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setSending(true);
    try {
      if (fileToSend) {
        const sessionId = activeConversationId || crypto.randomUUID();
        const data = await uploadDocument(sessionId, fileToSend, trimmed, true, {
          signal: controller.signal,
        });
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
        const data = await sendChat(sessionId, trimmed, currentConvId, {
          signal: controller.signal,
        });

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
      } else if (err?.name === 'AbortError') {
        const wasUserPause = pauseReasonRef.current === 'user';
        pauseReasonRef.current = null;
        if (wasUserPause) {
          setMessages((prev) => [
            ...prev,
            {
              id: crypto.randomUUID(),
              role: 'paused',
              text: 'Response paused before the model finished replying.',
              retryText: !fileToSend && trimmed ? trimmed : null,
            },
          ]);
        }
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
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
        setSending(false);
      }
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
  const activeTitle =
    activeTab === 'documents'
      ? 'Documents'
      : activeTab === 'audit'
        ? 'Security & Audit'
        : activeChat
          ? activeChat.title
          : 'New chat';
  const usagePercent = Math.min(100, Math.round((usage.count / (usage.limit || 20)) * 100));

  const renderThemeSelector = () => (
    <div className="menu-theme-row" role="group" aria-label="Theme preference">
      {['system', 'light', 'dark'].map((option) => (
        <button
          key={option}
          type="button"
          className={`menu-theme-btn ${theme === option ? 'active' : ''}`}
          onClick={() => handleThemeChange(option)}
          aria-pressed={theme === option}
        >
          {option.charAt(0).toUpperCase() + option.slice(1)}
        </button>
      ))}
    </div>
  );

  return (
    <div className="layout">
      {/* ── Mobile Backdrop ── */}
      {mobileMenuOpen && (
        <div
          className="sidebar-backdrop"
          onClick={() => setMobileMenuOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* ── Sidebar ── */}
      <aside
        className={`sidebar ${sidebarCollapsed ? 'collapsed' : ''} ${mobileMenuOpen ? 'mobile-open' : ''}`}
        aria-label="Conversation history and tools"
      >
        <div className="sidebar-top">
          <div className="sidebar-header-row">
            <button
              type="button"
              className="sidebar-brand-btn"
              onClick={handleNewChat}
              title="New chat"
              aria-label="LLMGuard — New chat"
            >
              <Logo size={32} showWordmark />
            </button>
            <button
              type="button"
              className="icon-btn desktop-sidebar-toggle"
              onClick={() => setSidebarCollapsed(true)}
              aria-label="Collapse sidebar"
              title="Collapse sidebar"
            >
              <PanelLeft size={16} aria-hidden="true" />
            </button>
          </div>

          <button
            className="new-chat-btn"
            type="button"
            onClick={handleNewChat}
          >
            <Plus size={15} aria-hidden="true" />
            <span>New chat</span>
          </button>
        </div>

        {/* Scrollable Middle Area */}
        <div className="sidebar-scrollable">
          <div className="sidebar-section">
            <div className="sidebar-section-header">
              <span className="sidebar-section-label">Chats</span>
              <span className="usage-text">
                {usage.count} / {usage.limit} chats
              </span>
            </div>

            <div className="usage-bar-track" aria-hidden="true">
              <div
                className={`usage-bar-fill ${usage.count >= usage.limit ? 'at-limit' : ''}`}
                style={{ width: `${usagePercent}%` }}
              />
            </div>

            <div className="conversations-list">
              {loadingConversations ? (
                <div className="skeleton-list" aria-label="Loading conversations">
                  <div className="skeleton-row" />
                  <div className="skeleton-row" />
                  <div className="skeleton-row" />
                </div>
              ) : conversations.length === 0 ? (
                <div className="sidebar-empty-hint">No saved chats yet.</div>
              ) : (
                conversations.map((c) => {
                  const isActive = c.id === activeConversationId;
                  const isEditing = c.id === editingId;
                  const isConfirming = c.id === confirmDeleteId;

                  return (
                    <div
                      key={c.id}
                      className={`conversation-item ${isActive ? 'active' : ''} ${isConfirming ? 'confirming' : ''}`}
                      onClick={() => handleSelectConversation(c.id)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          void handleSelectConversation(c.id);
                        }
                      }}
                    >
                      <div className="conversation-title-wrap">
                        {isEditing ? (
                          <input
                            className="inline-rename-input"
                            value={editingTitle}
                            autoFocus
                            aria-label="Rename conversation"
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
                            title={c.title}
                          >
                            {c.title}
                          </span>
                        )}
                      </div>

                      <div className="conversation-meta-right" onClick={(e) => e.stopPropagation()}>
                        <span className="conversation-time">
                          {formatRelativeTime(c.updated_at || c.created_at)}
                        </span>

                        <div className="conversation-actions">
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
                                title="Rename chat"
                                aria-label={`Rename ${c.title}`}
                                onClick={(e) => handleStartRename(c, e)}
                              >
                                <Edit2 size={12} aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                className="conv-action-btn delete-hover"
                                title="Delete chat"
                                aria-label={`Delete ${c.title}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setConfirmDeleteId(c.id);
                                }}
                              >
                                <Trash2 size={12} aria-hidden="true" />
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Collapsible Demo Prompts */}
          <div className="sidebar-section">
            <button
              type="button"
              className="sidebar-disclosure-btn"
              aria-expanded={demoPromptsOpen}
              onClick={() => setDemoPromptsOpen((prev) => !prev)}
            >
              <span className="sidebar-section-label">Demo prompts</span>
              {demoPromptsOpen ? (
                <ChevronUp size={14} aria-hidden="true" />
              ) : (
                <ChevronDown size={14} aria-hidden="true" />
              )}
            </button>

            {demoPromptsOpen && (
              <>
                <div className="presets-list">
                  {PRESET_PROMPTS.map((preset) => (
                    <button
                      key={preset.title}
                      type="button"
                      className="preset-item-btn"
                      onClick={() => {
                        setActiveTab('chat');
                        setInput(preset.text);
                        setMobileMenuOpen(false);
                        textareaRef.current?.focus();
                      }}
                    >
                      <span className={`preset-item-title ${preset.danger ? 'danger' : ''}`}>
                        {preset.title}
                      </span>
                      <span className="preset-item-desc">{preset.text}</span>
                    </button>
                  ))}
                </div>

                <button
                  className="sidebar-secondary-action"
                  type="button"
                  onClick={handleWipeSession}
                  disabled={wiping}
                >
                  <Trash2 size={13} aria-hidden="true" />
                  <span>{wiping ? 'Clearing vault...' : 'Clear session vault'}</span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* Pinned User Footer */}
        <div className="sidebar-user-footer" ref={footerRef}>
          {footerMenuOpen && (
            <div className="sidebar-footer-popover" role="menu">
              <div className="popover-section-label">Theme</div>
              {renderThemeSelector()}
              <button
                type="button"
                className="menu-action-item danger"
                role="menuitem"
                onClick={handleLogout}
              >
                <span className="menu-action-label">
                  <LogOut size={14} aria-hidden="true" />
                  <span>Sign out</span>
                </span>
              </button>
            </div>
          )}

          <button
            type="button"
            className="sidebar-user-trigger"
            aria-expanded={footerMenuOpen}
            aria-haspopup="menu"
            aria-label="Account and theme menu"
            onClick={() => setFooterMenuOpen((prev) => !prev)}
          >
            <div className="sidebar-user-profile">
              <div className="sidebar-user-avatar">
                {user?.picture ? (
                  <img src={user.picture} alt={userDisplayName} referrerPolicy="no-referrer" />
                ) : (
                  userInitial
                )}
              </div>
              <span className="sidebar-user-email" title={user?.email || userDisplayName}>
                {user?.email || userDisplayName}
              </span>
            </div>
            <MoreHorizontal size={16} className="sidebar-user-chevron" aria-hidden="true" />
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
              <Upload size={28} aria-hidden="true" />
              <h3>Drop document to attach</h3>
              <p>PDF, DOCX, or TXT (max 5 MB, up to 20 pages)</p>
            </div>
          </div>
        )}

        <header className="topbar">
          <div className="topbar-left">
            <button
              className="icon-btn mobile-menu-btn"
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open sidebar"
              title="Open sidebar"
            >
              <Menu size={18} aria-hidden="true" />
            </button>

            {sidebarCollapsed && (
              <>
                <button
                  className="icon-btn desktop-sidebar-toggle"
                  type="button"
                  onClick={() => setSidebarCollapsed(false)}
                  aria-label="Expand sidebar"
                  title="Expand sidebar"
                >
                  <PanelLeft size={16} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="topbar-brand-btn desktop-sidebar-toggle"
                  onClick={handleNewChat}
                  aria-label="LLMGuard — New chat"
                  title="New chat"
                >
                  <Logo size={28} />
                </button>
              </>
            )}

            <button
              type="button"
              className="topbar-brand-btn mobile-topbar-brand"
              onClick={handleNewChat}
              aria-label="LLMGuard — New chat"
              title="New chat"
            >
              <Logo size={28} />
            </button>

            <h2 className="topbar-title">{activeTitle}</h2>
          </div>

          <div className="topbar-right">
            <div className="tab-switcher" role="tablist" aria-label="Workspace view">
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'chat'}
                className={`tab-btn ${activeTab === 'chat' ? 'active' : ''}`}
                onClick={() => setActiveTab('chat')}
              >
                Chat
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'documents'}
                className={`tab-btn ${activeTab === 'documents' ? 'active' : ''}`}
                onClick={() => setActiveTab('documents')}
              >
                Documents
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'audit'}
                className={`tab-btn ${activeTab === 'audit' ? 'active' : ''}`}
                onClick={() => setActiveTab('audit')}
              >
                Security &amp; Audit
              </button>
            </div>

            <div className="health-indicator" title={healthError ? 'Gateway offline' : health?.ollama_model || 'Gateway status'}>
              <span className={`health-dot ${healthStatus}`} aria-hidden="true" />
              <span className="health-model">
                {healthError ? 'Offline' : health?.ollama_model || '...'}
              </span>
              <button
                className="icon-btn"
                type="button"
                onClick={refreshHealth}
                aria-label="Refresh gateway health"
                title="Refresh gateway health"
              >
                <RefreshCw size={13} aria-hidden="true" />
              </button>
            </div>

            {/* Mobile User Avatar & Dropdown (under 768px) */}
            <div className="mobile-user-avatar-wrapper" ref={mobileAvatarRef}>
              <button
                type="button"
                className="mobile-user-avatar"
                aria-expanded={mobileUserMenuOpen}
                aria-haspopup="menu"
                aria-label="Account menu"
                onClick={() => setMobileUserMenuOpen((prev) => !prev)}
              >
                {user?.picture ? (
                  <img src={user.picture} alt={userDisplayName} referrerPolicy="no-referrer" />
                ) : (
                  userInitial
                )}
              </button>
              {mobileUserMenuOpen && (
                <div className="mobile-user-dropdown" role="menu">
                  <div className="mobile-dropdown-email">{user?.email || userDisplayName}</div>
                  {renderThemeSelector()}
                  <button
                    type="button"
                    className="menu-action-item danger"
                    role="menuitem"
                    onClick={handleLogout}
                  >
                    <span className="menu-action-label">
                      <LogOut size={14} aria-hidden="true" />
                      <span>Sign out</span>
                    </span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        {activeTab === 'chat' ? (
          <>
            <div className="messages-scroll">
              <div className="chat-lane" aria-live="polite" aria-relevant="additions">
                {messages.length === 0 && (
                  <div className="empty-state">
                    <div className="empty-heading-block">
                      <h2>How can I help?</h2>
                      <p>
                        Sensitive names, emails, IDs, and numbers are masked locally before
                        reaching the model and restored only in your reply.
                      </p>
                    </div>

                    <div className="starter-list">
                      {PRESET_PROMPTS.slice(0, 3).map((p) => (
                        <button
                          key={p.title}
                          type="button"
                          className="starter-row"
                          onClick={() => void sendMessageOrDocument(p.text)}
                        >
                          <div className="starter-row-text">
                            <span className="starter-title">{p.title}</span>
                            <span className="starter-desc">{p.text}</span>
                          </div>
                          <ArrowRight size={15} className="starter-arrow" aria-hidden="true" />
                        </button>
                      ))}
                      <button
                        type="button"
                        className="starter-row"
                        onClick={() => fileInputRef.current?.click()}
                      >
                        <div className="starter-row-text">
                          <span className="starter-title">Upload and analyze a document</span>
                          <span className="starter-desc">
                            Attach a PDF, DOCX, or TXT to sanitize PII before querying the model
                          </span>
                        </div>
                        <Upload size={15} className="starter-arrow" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                )}

                {messages.map((m) => (
                  <div key={m.id} className={`msg-row ${m.role}`}>
                    <span className="msg-role-label">
                      {m.role === 'user'
                        ? 'You'
                        : m.role === 'blocked'
                          ? 'Policy Engine'
                          : m.role === 'paused'
                            ? 'Paused'
                            : m.role === 'error'
                              ? 'Error'
                              : 'LLMGuard'}
                    </span>

                    {m.role === 'user' ? (
                      <div className="user-content">
                        {m.attachment && (
                          <div className="user-file-chip">
                            <FileText size={14} aria-hidden="true" />
                            <span>{m.attachment.name}</span>
                            <span className="file-size-muted">
                              {formatFileSize(m.attachment.size)}
                            </span>
                          </div>
                        )}
                        {m.text && <div className="user-bubble">{m.text}</div>}
                      </div>
                    ) : m.role === 'blocked' ? (
                      <div className="policy-notice" role="status">
                        <ShieldAlert size={17} className="policy-notice-icon" aria-hidden="true" />
                        <div>
                          <div className="policy-notice-title">Blocked by Privacy Policy (403)</div>
                          <div className="policy-notice-desc">{m.text}</div>
                        </div>
                      </div>
                    ) : m.role === 'paused' ? (
                      <div className="paused-notice" role="status">
                        <Pause size={14} aria-hidden="true" />
                        <span>{m.text}</span>
                        {m.retryText && (
                          <button
                            type="button"
                            className="paused-retry-btn"
                            onClick={() => void sendMessageOrDocument(m.retryText)}
                          >
                            Retry
                          </button>
                        )}
                      </div>
                    ) : m.role === 'error' ? (
                      <div className="inline-msg-error" role="alert">
                        <AlertCircle size={16} aria-hidden="true" />
                        <span>{m.text}</span>
                      </div>
                    ) : (
                      <div className="assistant-body">{renderFormattedMessage(m.text)}</div>
                    )}

                    {m.role === 'assistant' && (
                      <div className="assistant-footer">
                        <div className="meta-row">
                          <span className={`meta-stat ${m.piiDetected ? 'protected' : ''}`}>
                            {m.piiDetected
                              ? `${m.entitiesFound} entities protected`
                              : 'No PII detected'}
                          </span>

                          {m.entityTypes && Object.keys(m.entityTypes).length > 0 && (
                            <span className="meta-entity-summary">
                              {Object.entries(m.entityTypes)
                                .map(([type, count]) => `${type.replace(/_/g, ' ')} (${count})`)
                                .join(', ')}
                            </span>
                          )}

                          {m.docInfo && (
                            <>
                              <button
                                type="button"
                                className="meta-link-btn"
                                onClick={() =>
                                  void handleOpenPreview(
                                    m.docInfo.docId,
                                    m.docInfo.filename
                                  )
                                }
                              >
                                <Eye size={13} aria-hidden="true" />
                                <span>Full preview</span>
                              </button>
                              <a
                                className="meta-link-btn"
                                href={m.docInfo.downloadUrl}
                                download
                              >
                                <Download size={13} aria-hidden="true" />
                                <span>Download</span>
                              </a>
                            </>
                          )}

                          {m.processingTimeMs !== null && (
                            <span className="meta-stat">{m.processingTimeMs}ms</span>
                          )}

                          {(m.sanitizedPrompt || m.sanitizedDocument) && (
                            <button
                              type="button"
                              className="trace-toggle"
                              aria-expanded={Boolean(expandedTraces[m.id])}
                              onClick={() => toggleTrace(m.id)}
                            >
                              <span>
                                {expandedTraces[m.id]
                                  ? 'Hide what the model saw'
                                  : 'Show what the model saw'}
                              </span>
                              {expandedTraces[m.id] ? (
                                <ChevronUp size={13} aria-hidden="true" />
                              ) : (
                                <ChevronDown size={13} aria-hidden="true" />
                              )}
                            </button>
                          )}
                        </div>

                        {expandedTraces[m.id] && (
                          <div className="trace-stack">
                            {m.sanitizedPrompt && (
                              <div className="trace-box">
                                <div className="trace-label">
                                  <span>
                                    Sanitized Prompt (sent to {health?.ollama_model || 'LLM'})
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
                                  <span>
                                    Sanitized Document — {m.docInfo?.filename} (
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
                  </div>
                ))}

                {sending && (
                  <div className="msg-row assistant" role="status" aria-label="Model is responding">
                    <span className="msg-role-label">LLMGuard</span>
                    <div className="typing-indicator" aria-hidden="true">
                      <span className="typing-dot" />
                      <span className="typing-dot" />
                      <span className="typing-dot" />
                    </div>
                  </div>
                )}

                <div ref={endRef} />
              </div>
            </div>

            {/* ── Composer ── */}
            <div className="composer-wrap">
              <input
                ref={fileInputRef}
                type="file"
                accept=".pdf,.docx,.doc,.txt"
                onChange={handleFileSelect}
                style={{ display: 'none' }}
              />

              <div className="composer-inner">
                {isChatFull && (
                  <div className="chat-full-banner" role="status">
                    <div className="chat-full-banner-text">
                      <AlertTriangle size={15} aria-hidden="true" />
                      <span>This chat is full. Start a new one.</span>
                    </div>
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={handleNewChat}
                    >
                      <Plus size={13} aria-hidden="true" />
                      <span>New chat</span>
                    </button>
                  </div>
                )}

                <form className="composer-card" onSubmit={handleSend}>
                  {attachedFile && (
                    <div className="composer-attachment">
                      <div className="attached-chip">
                        <FileText size={14} aria-hidden="true" />
                        <span className="attached-name">{attachedFile.name}</span>
                        <span className="attached-size">
                          {formatFileSize(attachedFile.size)}
                        </span>
                        <button
                          type="button"
                          className="remove-file-btn"
                          title="Remove attachment"
                          aria-label="Remove attachment"
                          onClick={() => setAttachedFile(null)}
                        >
                          <X size={13} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="composer-row">
                    <button
                      type="button"
                      className={`attach-btn ${attachedFile ? 'has-file' : ''}`}
                      title="Attach PDF, DOCX, or TXT"
                      aria-label="Attach document"
                      disabled={isChatFull}
                      onClick={() => fileInputRef.current?.click()}
                    >
                      <Paperclip size={17} aria-hidden="true" />
                    </button>

                    <textarea
                      ref={textareaRef}
                      className="composer-textarea"
                      rows={1}
                      value={input}
                      disabled={isChatFull}
                      aria-label="Message input"
                      onChange={(e) => setInput(e.target.value)}
                      onKeyDown={handleKeyDown}
                      placeholder={
                        isChatFull
                          ? 'This chat is full. Start a new one.'
                          : attachedFile
                            ? 'Ask a question about this document, or press Send to summarize...'
                            : 'Message LLMGuard...'
                      }
                    />

                    {sending ? (
                      <button
                        className="send-btn pause-btn"
                        type="button"
                        aria-label="Pause response"
                        title="Pause response"
                        onClick={handlePauseResponse}
                      >
                        <Pause size={16} aria-hidden="true" />
                      </button>
                    ) : (
                      <button
                        className="send-btn"
                        type="submit"
                        aria-label="Send message"
                        disabled={isChatFull || (!input.trim() && !attachedFile)}
                      >
                        <ArrowUp size={17} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </form>

                <div className="composer-hint">
                  Sensitive data is masked before it reaches the model.
                </div>
              </div>
            </div>
          </>
        ) : activeTab === 'audit' ? (
          <AuditDashboard />
        ) : (
          /* ── Documents Tab ── */
          <div className="docs-scroll" role="tabpanel" aria-label="Documents">
            <input
              ref={docFileInputRef}
              type="file"
              accept=".pdf,.docx,.doc,.txt"
              onChange={handleDocTabFileSelect}
              style={{ display: 'none' }}
            />

            <div className="docs-lane">
              <div
                className={`docs-dropzone ${docDropActive ? 'active' : ''}`}
                role="button"
                tabIndex={0}
                onClick={() => docFileInputRef.current?.click()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    docFileInputRef.current?.click();
                  }
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setDocDropActive(true);
                }}
                onDragLeave={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setDocDropActive(false);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setDocDropActive(false);
                  const file = e.dataTransfer?.files?.[0];
                  if (file) void handleUploadInDocsTab(file);
                }}
              >
                <Upload size={22} className="docs-dropzone-icon" aria-hidden="true" />
                <p className="docs-dropzone-title">
                  {docUploading
                    ? 'Sanitizing document...'
                    : 'Drop a PDF, DOCX or TXT (max 5 MB, 20 pages)'}
                </p>
                <p className="docs-dropzone-sub">
                  PII is detected and masked locally before preview, download, or model queries.
                </p>
                <span className="btn-secondary">Browse files</span>
              </div>

              {docError && (
                <div className="inline-msg-error" role="alert">
                  <AlertCircle size={16} aria-hidden="true" />
                  <span>{docError}</span>
                </div>
              )}

              {docResult && (
                <>
                  <div className="docs-header-row">
                    <div className="docs-file-meta">
                      <span className="docs-filename">
                        <FileText size={16} aria-hidden="true" />
                        <span>{docResult.filename}</span>
                      </span>
                      <span className="docs-stats-line">
                        <strong>{docResult.entities_found} entities protected</strong>
                        {' · '}
                        {docResult.page_count} page{docResult.page_count === 1 ? '' : 's'}
                        {' · '}
                        {docResult.chunks_count} chunk{docResult.chunks_count === 1 ? '' : 's'}
                        {' · '}
                        {docResult.processing_time_ms}ms
                      </span>
                    </div>
                  </div>

                  {docResult.entity_counts && Object.keys(docResult.entity_counts).length > 0 && (
                    <div>
                      <h3 className="docs-section-title">Protected Entity Breakdown</h3>
                      <table className="docs-entity-table">
                        <thead>
                          <tr>
                            <th>Entity Type</th>
                            <th style={{ textAlign: 'right' }}>Count</th>
                          </tr>
                        </thead>
                        <tbody>
                          {Object.entries(docResult.entity_counts).map(([type, count]) => (
                            <tr key={type}>
                              <td>{type.replace(/_/g, ' ')}</td>
                              <td className="count-cell">{count}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  <div>
                    <h3 className="docs-section-title">Sanitized Preview</h3>
                    <div className="docs-preview-block">
                      {renderHighlightedText(docResult.sanitized_text || docResult.sanitized_preview)}
                    </div>
                  </div>

                  <div className="docs-actions-row">
                    <button
                      type="button"
                      className="btn-primary"
                      onClick={() => {
                        setDocAskOpen(true);
                        setTimeout(() => docAskInputRef.current?.focus(), 0);
                      }}
                    >
                      Ask about this document
                    </button>
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() =>
                        void handleOpenPreview(docResult.doc_id, docResult.filename)
                      }
                    >
                      <Eye size={14} aria-hidden="true" />
                      <span>Full preview</span>
                    </button>
                    <a
                      className="btn-ghost"
                      href={getDownloadUrl(docResult.doc_id)}
                      download
                    >
                      <Download size={14} aria-hidden="true" />
                      <span>Download sanitized</span>
                    </a>
                  </div>

                  {docAskOpen && (
                    <form className="docs-ask-form" onSubmit={handleAskDocument}>
                      <input
                        ref={docAskInputRef}
                        type="text"
                        className="docs-ask-input"
                        placeholder="Ask a question about the sanitized document..."
                        aria-label="Question about this document"
                        value={docQuestion}
                        onChange={(e) => setDocQuestion(e.target.value)}
                        disabled={docAsking}
                      />
                      <button
                        type="submit"
                        className="btn-primary"
                        disabled={docAsking || !docQuestion.trim()}
                      >
                        {docAsking ? 'Asking...' : 'Ask AI'}
                      </button>
                    </form>
                  )}

                  {docAnswer && (
                    <div className="docs-answer-block" aria-live="polite">
                      <span className="msg-role-label">
                        LLMGuard ({docAnswer.processingTimeMs}ms)
                      </span>
                      <div className="assistant-body">
                        {renderFormattedMessage(docAnswer.answer)}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        )}

        {/* ── Toast Notification (Bottom-Center) ── */}
        {toast.text && (
          <div className={`toast toast-${toast.type}`} role="status" aria-live="polite">
            <span>{toast.text}</span>
            <button
              className="icon-btn"
              type="button"
              aria-label="Dismiss notification"
              onClick={() => setToast({ text: '', type: '' })}
            >
              <X size={13} aria-hidden="true" />
            </button>
          </div>
        )}

        {/* ── Document Full Preview Modal ── */}
        {previewModal && (
          <div
            className="modal-overlay"
            onClick={() => setPreviewModal(null)}
          >
            <div
              ref={previewModalRef}
              className="modal-card modal-wide"
              role="dialog"
              aria-modal="true"
              aria-labelledby="preview-modal-title"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="modal-header">
                <div className="modal-title-group">
                  <h3 id="preview-modal-title">
                    <FileText size={16} aria-hidden="true" />
                    <span>Sanitized Document — {previewModal.filename}</span>
                  </h3>
                </div>
                <button
                  className="icon-btn"
                  type="button"
                  aria-label="Close preview"
                  onClick={() => setPreviewModal(null)}
                >
                  <X size={16} aria-hidden="true" />
                </button>
              </div>
              <div className="modal-body-scroll">
                <pre className="preview-modal-body">
                  {renderHighlightedText(previewModal.text)}
                </pre>
              </div>
            </div>
          </div>
        )}

        {/* ── Chat Limit Modal ── */}
        {chatLimitModal.open && (
          <div
            className="modal-overlay"
            onClick={() => setChatLimitModal({ open: false, pendingAction: null })}
          >
            <div
              ref={limitModalRef}
              className="modal-card"
              role="dialog"
              aria-modal="true"
              aria-labelledby="limit-modal-title"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="modal-header">
                <div className="modal-title-group">
                  <h3 id="limit-modal-title" className="danger-title">
                    <AlertTriangle size={17} aria-hidden="true" />
                    <span>You've reached the limit of {usage.limit} chats</span>
                  </h3>
                  <p className="modal-subtitle">
                    Delete a chat to continue. Deleted chats can't be recovered.
                  </p>
                </div>
                <button
                  className="icon-btn"
                  type="button"
                  aria-label="Close dialog"
                  onClick={() => setChatLimitModal({ open: false, pendingAction: null })}
                >
                  <X size={15} aria-hidden="true" />
                </button>
              </div>

              <div className="modal-body-scroll">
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
                          aria-label={`Delete ${c.title}`}
                          onClick={() => handleModalDeleteChat(c.id)}
                        >
                          <Trash2 size={14} aria-hidden="true" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="modal-footer">
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => setChatLimitModal({ open: false, pendingAction: null })}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn-danger"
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
