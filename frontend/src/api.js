const API_BASE = import.meta.env.VITE_API_URL || '/api';

export class GatewayError extends Error {
  constructor(message, status, code = 'ERROR') {
    super(message);
    this.name = 'GatewayError';
    this.status = status;
    this.code = code;
  }
}

export async function fetchHealth() {
  const res = await fetch(`${API_BASE}/health`);
  if (!res.ok) {
    throw new GatewayError('Gateway health check failed', res.status, 'HEALTH_ERROR');
  }
  return res.json();
}

export async function sendChat(sessionId, message) {
  const res = await fetch(`${API_BASE}/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ session_id: sessionId, message }),
  });

  const data = await res.json().catch(() => ({}));

  if (!res.ok) {
    const detail = data.detail || `Request failed with status ${res.status}`;
    const code =
      res.status === 403
        ? 'POLICY_BLOCKED'
        : res.status === 503 || res.status === 504 || res.status === 502
          ? 'OLLAMA_UNAVAILABLE'
          : 'API_ERROR';
    throw new GatewayError(detail, res.status, code);
  }

  return data;
}

export async function uploadDocument(sessionId, file, question = '', analyze = true) {
  const formData = new FormData();
  formData.append('file', file);
  formData.append('session_id', sessionId);
  formData.append('analyze', analyze ? 'true' : 'false');
  if (question.trim()) {
    formData.append('question', question);
  }

  const res = await fetch(`${API_BASE}/upload`, {
    method: 'POST',
    body: formData,
  });

  const data = await res.json().catch(() => ({}));

  if (!res.ok) {
    const detail = data.detail || `Upload failed with status ${res.status}`;
    const code = res.status === 403 ? 'POLICY_BLOCKED' : 'UPLOAD_ERROR';
    throw new GatewayError(detail, res.status, code);
  }

  return data;
}

export async function getDocumentPreview(docId) {
  const res = await fetch(`${API_BASE}/upload/preview/${encodeURIComponent(docId)}`);
  if (!res.ok) {
    throw new GatewayError('Failed to fetch document preview', res.status, 'PREVIEW_ERROR');
  }
  return res.json();
}

export async function askUploadedDocument(docId, question) {
  const res = await fetch(`${API_BASE}/upload/${encodeURIComponent(docId)}/ask`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new GatewayError(
      data.detail || `Question failed with status ${res.status}`,
      res.status,
      'ASK_ERROR'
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
  });
  if (!res.ok) {
    throw new GatewayError('Failed to clear session', res.status, 'DELETE_ERROR');
  }
  return res.json();
}
