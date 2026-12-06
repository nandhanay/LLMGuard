const API_BASE = import.meta.env.VITE_API_URL || '/api';

export class GatewayError extends Error {
  constructor(message, status, code = 'ERROR', data = null) {
    super(message);
    this.name = 'GatewayError';
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

export class ChatLimitError extends Error {
  constructor(limit = 20, message = null) {
    super(message || `You've reached the limit of ${limit} chats`);
    this.name = 'ChatLimitError';
    this.status = 409;
    this.code = 'CHAT_LIMIT_REACHED';
    this.limit = limit;
  }
}

export class MessageLimitError extends Error {
  constructor(limit = 100, message = null) {
    super(message || 'This chat is full. Start a new one.');
    this.name = 'MessageLimitError';
    this.status = 409;
    this.code = 'MESSAGE_LIMIT_REACHED';
    this.limit = limit;
  }
}

function parseLimitError(data, status) {
  if (status !== 409) return null;
  const error =
    (typeof data?.error === 'string' && data.error) ||
    (typeof data?.detail?.error === 'string' && data.detail.error) ||
    (typeof data?.detail === 'string' && data.detail) ||
    '';
  const limit = data?.limit ?? data?.detail?.limit ?? null;

  if (error === 'chat_limit_reached') {
    return new ChatLimitError(limit);
  }
  if (error === 'message_limit_reached') {
    return new MessageLimitError(limit);
  }
  return null;
}

let onUnauthorizedHandler = null;

export function setOnUnauthorized(handler) {
  onUnauthorizedHandler = handler;
}

function handle401() {
  if (onUnauthorizedHandler) {
    onUnauthorizedHandler();
  }
}

export async function fetchHealth() {
  const res = await fetch(`${API_BASE}/health`, {
    credentials: 'include',
  });
  if (!res.ok) {
    if (res.status === 401) handle401();
    throw new GatewayError('Gateway health check failed', res.status, 'HEALTH_ERROR');
  }
  return res.json();
}

export async function sendChat(sessionId, message, conversationId = null, options = {}) {
  const payload = { session_id: sessionId, message };
  if (conversationId) {
    payload.conversation_id = conversationId;
  }
  const res = await fetch(`${API_BASE}/chat`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: options.signal,
  });

  const data = await res.json().catch(() => ({}));

  if (!res.ok) {
    if (res.status === 401) handle401();

    const limitErr = parseLimitError(data, res.status);
    if (limitErr) throw limitErr;

    const detail =
      (typeof data.detail === 'string' && data.detail) ||
      (typeof data.error === 'string' && data.error) ||
      (data.detail?.message) ||
      `Request failed with status ${res.status}`;

    const code =
      res.status === 403
        ? 'POLICY_BLOCKED'
        : res.status === 401
          ? 'UNAUTHORIZED'
          : res.status === 503 || res.status === 504 || res.status === 502
            ? 'OLLAMA_UNAVAILABLE'
            : 'API_ERROR';
    throw new GatewayError(detail, res.status, code, data);
  }

  return data;
}

export async function uploadDocument(sessionId, file, question = '', analyze = true, options = {}) {
  const formData = new FormData();
  formData.append('file', file);
  formData.append('session_id', sessionId);
  formData.append('analyze', analyze ? 'true' : 'false');
  if (question.trim()) {
    formData.append('question', question);
  }

  const res = await fetch(`${API_BASE}/upload`, {
    method: 'POST',
    credentials: 'include',
    body: formData,
    signal: options.signal,
  });

  const data = await res.json().catch(() => ({}));

  if (!res.ok) {
    if (res.status === 401) handle401();
    const limitErr = parseLimitError(data, res.status);
    if (limitErr) throw limitErr;

    const detail =
      (typeof data.detail === 'string' && data.detail) ||
      (typeof data.error === 'string' && data.error) ||
      `Upload failed with status ${res.status}`;
    const code =
      res.status === 403
        ? 'POLICY_BLOCKED'
        : res.status === 401
          ? 'UNAUTHORIZED'
          : 'UPLOAD_ERROR';
    throw new GatewayError(detail, res.status, code, data);
  }

  return data;
}

export async function getDocumentPreview(docId) {
  const res = await fetch(`${API_BASE}/upload/preview/${encodeURIComponent(docId)}`, {
    credentials: 'include',
  });
  if (!res.ok) {
    if (res.status === 401) handle401();
    const data = await res.json().catch(() => ({}));
    throw new GatewayError(
      data.detail || 'Failed to fetch document preview',
      res.status,
      res.status === 403 ? 'POLICY_BLOCKED' : 'PREVIEW_ERROR'
    );
  }
  return res.json();
}

export async function askUploadedDocument(docId, question) {
  const res = await fetch(`${API_BASE}/upload/${encodeURIComponent(docId)}/ask`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401) handle401();
    throw new GatewayError(
      data.detail || `Question failed with status ${res.status}`,
      res.status,
      res.status === 403 ? 'POLICY_BLOCKED' : 'ASK_ERROR'
    );
  }
  return data;
}

export function getDownloadUrl(docId) {
  return `${API_BASE}/upload/download/${encodeURIComponent(docId)}`;
}

export async function deleteSession(sessionId) {
  const res = await fetch(`${API_BASE}/session/${encodeURIComponent(sessionId)}`, {
    method: 'DELETE',
    credentials: 'include',
  });
  if (!res.ok) {
    if (res.status === 401) handle401();
    throw new GatewayError('Failed to clear session', res.status, 'DELETE_ERROR');
  }
  return res.json();
}

// ── Auth API Functions ─────────────────────────────────────────

export async function fetchAuthMe() {
  const res = await fetch(`${API_BASE}/auth/me`, {
    credentials: 'include',
  });
  if (!res.ok) {
    throw new GatewayError('Failed to check auth status', res.status, 'AUTH_ERROR');
  }
  return res.json();
}

export async function logoutUser() {
  const res = await fetch(`${API_BASE}/auth/logout`, {
    method: 'POST',
    credentials: 'include',
  });
  return res.json().catch(() => ({ success: true }));
}

export async function devLoginApi(email, name = '') {
  const res = await fetch(`${API_BASE}/auth/dev-login`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, name }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new GatewayError(data.detail || 'Dev login failed', res.status, 'DEV_LOGIN_FAILED');
  }
  return data;
}

export function getGoogleLoginUrl() {
  if (import.meta.env.VITE_API_URL) {
    return `${import.meta.env.VITE_API_URL}/auth/login`;
  }
  // If running on Vite dev server (port 5173), direct top-level navigation directly to FastAPI on port 8000
  if (typeof window !== 'undefined' && window.location.hostname === 'localhost' && window.location.port === '5173') {
    return 'http://localhost:8000/auth/login';
  }
  return `${API_BASE}/auth/login`;
}

// ── Conversations API Functions ──────────────────────────────────

export async function fetchConversations() {
  const res = await fetch(`${API_BASE}/conversations`, {
    credentials: 'include',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401) handle401();
    throw new GatewayError(data.detail || 'Failed to fetch conversations', res.status, 'FETCH_CONVERSATIONS_ERROR', data);
  }
  return data;
}

export async function createConversation(title = 'New chat') {
  const res = await fetch(`${API_BASE}/conversations`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401) handle401();
    const limitErr = parseLimitError(data, res.status);
    if (limitErr) throw limitErr;

    const detail =
      (typeof data.detail === 'string' && data.detail) ||
      (typeof data.error === 'string' && data.error) ||
      'Failed to create conversation';
    throw new GatewayError(detail, res.status, 'CREATE_CONVERSATION_ERROR', data);
  }
  return data;
}

export async function fetchConversation(conversationId) {
  const res = await fetch(`${API_BASE}/conversations/${encodeURIComponent(conversationId)}`, {
    credentials: 'include',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401) handle401();
    throw new GatewayError(data.detail || 'Failed to fetch conversation', res.status, 'FETCH_CONVERSATION_ERROR', data);
  }
  return data;
}

export async function renameConversation(conversationId, title) {
  const res = await fetch(`${API_BASE}/conversations/${encodeURIComponent(conversationId)}`, {
    method: 'PATCH',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401) handle401();
    throw new GatewayError(data.detail || 'Failed to rename conversation', res.status, 'RENAME_CONVERSATION_ERROR', data);
  }
  return data;
}

export async function deleteConversation(conversationId) {
  const res = await fetch(`${API_BASE}/conversations/${encodeURIComponent(conversationId)}`, {
    method: 'DELETE',
    credentials: 'include',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401) handle401();
    throw new GatewayError(data.detail || 'Failed to delete conversation', res.status, 'DELETE_CONVERSATION_ERROR', data);
  }
  return data;
}

// ── Audit Analytics API ────────────────────────────────────────

export async function fetchAuditAnalytics(limit = 50) {
  const res = await fetch(`${API_BASE}/audit/analytics?limit=${encodeURIComponent(limit)}`, {
    credentials: 'include',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401) handle401();
    throw new GatewayError(
      data.detail || 'Failed to load security audit analytics',
      res.status,
      'AUDIT_ANALYTICS_ERROR',
      data
    );
  }
  return data;
}

