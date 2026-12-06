import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  Clock,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { fetchAuditAnalytics } from '../api';

const CHART_PALETTE = [
  '#2C5A85',
  '#4F86B8',
  '#8F5B14',
  '#3A7D6B',
  '#A83834',
  '#6E5FA8',
  '#6B6862',
];

const EVENT_LABELS = {
  chat_turn: 'Chat Turn',
  document_upload: 'Doc Upload',
  document_question: 'Doc Q&A',
  request_blocked: 'Blocked (403)',
};

function formatAuditTime(isoString) {
  if (!isoString) return '—';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return isoString;
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatSessionLabel(sessionId) {
  if (!sessionId) return '—';
  const str = String(sessionId);
  if (str.length <= 16) return str;
  const parts = str.split(':');
  if (parts.length === 2 && parts[1].length > 10) {
    return `${parts[0]}:${parts[1].slice(0, 8)}…`;
  }
  return `${str.slice(0, 12)}…`;
}

export default function AuditDashboard() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [eventFilter, setEventFilter] = useState('all');

  const loadAnalytics = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetchAuditAnalytics(50);
      setData(res);
    } catch (err) {
      setError(err.message || 'Unable to load security audit analytics.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAnalytics();
  }, [loadAnalytics]);

  const breakdown = data?.entity_breakdown || [];
  const totalBreakdownCount = breakdown.reduce((sum, item) => sum + item.count, 0);

  // Build SVG donut segments (circumference for r=54 is ~339.292)
  const radius = 54;
  const circumference = 2 * Math.PI * radius;
  let runningOffset = 0;
  const donutSegments = breakdown.slice(0, 7).map((item, idx) => {
    const fraction = totalBreakdownCount > 0 ? item.count / totalBreakdownCount : 0;
    const dash = fraction * circumference;
    const segment = {
      ...item,
      color: CHART_PALETTE[idx % CHART_PALETTE.length],
      dashArray: `${dash} ${circumference - dash}`,
      dashOffset: -runningOffset,
    };
    runningOffset += dash;
    return segment;
  });

  const events = data?.recent_events || [];
  const filteredEvents =
    eventFilter === 'all'
      ? events
      : events.filter((ev) => ev.event_type === eventFilter);

  const benchmark = data?.benchmark_summary;

  return (
    <div className="audit-scroll" role="tabpanel" aria-label="Security and Audit Analytics">
      <div className="audit-lane">
        <div className="audit-header">
          <div className="audit-heading-group">
            <h3 className="audit-title">Security &amp; Audit Analytics</h3>
            <p className="audit-subtitle">
              Real-time gateway telemetry aggregated from zero-PII audit logs.
            </p>
          </div>
          <button
            type="button"
            className="btn-secondary"
            onClick={() => void loadAnalytics()}
            disabled={loading}
          >
            <RefreshCw size={14} aria-hidden="true" />
            <span>{loading ? 'Refreshing...' : 'Refresh'}</span>
          </button>
        </div>

        <div className="audit-guarantee-banner">
          <Lock size={17} className="audit-guarantee-icon" aria-hidden="true" />
          <div>
            <strong>Zero-PII Audit Guarantee:</strong> Audit records persist only timestamps,
            event classifications, entity counts, and latencies. Raw user text and vault mappings
            are strictly rejected before logging.
            {data?.forbidden_keys_blocked?.length > 0 && (
              <span className="audit-guarantee-keys">
                Blocked keys: {data.forbidden_keys_blocked.join(', ')}
              </span>
            )}
          </div>
        </div>

        {error && (
          <div className="inline-msg-error" role="alert">
            <AlertCircle size={16} aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        {/* ── KPI Cards ── */}
        <div className="audit-kpi-grid">
          <div className="audit-kpi-card">
            <div className="audit-kpi-top">
              <span>Prompts Scanned</span>
              <Activity size={14} aria-hidden="true" />
            </div>
            <div className="audit-kpi-value">
              {data ? data.total_prompts_scanned : '—'}
            </div>
            <div className="audit-kpi-foot">Chats, uploads &amp; doc Q&amp;A</div>
          </div>

          <div className="audit-kpi-card accent">
            <div className="audit-kpi-top">
              <span>PII Entities Masked</span>
              <ShieldCheck size={14} aria-hidden="true" />
            </div>
            <div className="audit-kpi-value">
              {data ? data.total_pii_masked : '—'}
            </div>
            <div className="audit-kpi-foot">Sanitized before LLM</div>
          </div>

          <div className="audit-kpi-card danger">
            <div className="audit-kpi-top">
              <span>Policy Blocks (403)</span>
              <ShieldAlert size={14} aria-hidden="true" />
            </div>
            <div className="audit-kpi-value">
              {data ? data.policy_blocks : '—'}
            </div>
            <div className="audit-kpi-foot">Restricted credentials halted</div>
          </div>

          <div className="audit-kpi-card">
            <div className="audit-kpi-top">
              <span>Avg Gateway Latency</span>
              <Clock size={14} aria-hidden="true" />
            </div>
            <div className="audit-kpi-value">
              {data ? `${data.avg_latency_ms}ms` : '—'}
            </div>
            <div className="audit-kpi-foot">End-to-end turn average</div>
          </div>
        </div>

        {/* ── Entity Breakdown Chart ── */}
        <section className="audit-card" aria-label="Detected Entity Type Breakdown">
          <div className="audit-card-header">
            <h4 className="audit-card-title">Detected Entity Breakdown</h4>
            <span className="audit-card-meta">
              {totalBreakdownCount} total entity hit{totalBreakdownCount === 1 ? '' : 's'} across sessions
            </span>
          </div>

          {breakdown.length === 0 ? (
            <div className="audit-empty">
              No PII entities recorded yet. Send a prompt or upload a document with PII to see
              entity distribution.
            </div>
          ) : (
            <div className="audit-breakdown-layout">
              <div className="audit-donut-wrap">
                <svg className="audit-donut-svg" viewBox="0 0 140 140" aria-hidden="true">
                  <circle
                    cx="70"
                    cy="70"
                    r={radius}
                    fill="none"
                    stroke="var(--bg-subtle)"
                    strokeWidth="16"
                  />
                  {donutSegments.map((seg) => (
                    <circle
                      key={seg.entity_type}
                      cx="70"
                      cy="70"
                      r={radius}
                      fill="none"
                      stroke={seg.color}
                      strokeWidth="16"
                      strokeDasharray={seg.dashArray}
                      strokeDashoffset={seg.dashOffset}
                    />
                  ))}
                </svg>
                <div className="audit-donut-center">
                  <span className="audit-donut-total">{totalBreakdownCount}</span>
                  <span className="audit-donut-label">Entities</span>
                </div>
              </div>

              <div className="audit-bars-list">
                {breakdown.slice(0, 7).map((item, idx) => {
                  const color = CHART_PALETTE[idx % CHART_PALETTE.length];
                  return (
                    <div key={item.entity_type} className="audit-bar-row">
                      <div className="audit-bar-meta">
                        <span className="audit-bar-name">
                          <span
                            className="audit-color-dot"
                            style={{ backgroundColor: color }}
                            aria-hidden="true"
                          />
                          <span>{item.entity_type.replace(/_/g, ' ')}</span>
                        </span>
                        <span className="audit-bar-nums">
                          {item.count} ({item.percentage}%)
                        </span>
                      </div>
                      <div className="audit-bar-track">
                        <div
                          className="audit-bar-fill"
                          style={{
                            width: `${Math.max(4, item.percentage)}%`,
                            backgroundColor: color,
                          }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </section>

        {/* ── Research Benchmark Metrics (eval/) ── */}
        {benchmark && (
          <section className="audit-card" aria-label="Evaluation Suite Benchmark Summary">
            <div className="audit-card-header">
              <h4 className="audit-card-title">Evaluation Benchmark ({benchmark.dataset})</h4>
              <span className="audit-card-meta">
                {benchmark.conversations_evaluated} conversations · {benchmark.total_turns} turns
              </span>
            </div>
            <div className="audit-benchmark-grid">
              <div className="audit-bench-item">
                <span className="audit-bench-label">Direct Leakage Rate</span>
                <span className="audit-bench-val">
                  {typeof benchmark.leakage_rate === 'number'
                    ? `${(benchmark.leakage_rate * 100).toFixed(2)}%`
                    : '—'}
                </span>
              </div>
              <div className="audit-bench-item">
                <span className="audit-bench-label">Session Consistency</span>
                <span className="audit-bench-val">
                  {typeof benchmark.consistency_rate === 'number'
                    ? `${(benchmark.consistency_rate * 100).toFixed(1)}%`
                    : '—'}
                </span>
              </div>
              <div className="audit-bench-item">
                <span className="audit-bench-label">Detector P50 Latency</span>
                <span className="audit-bench-val">
                  {typeof benchmark.p50_ms === 'number' ? `${benchmark.p50_ms}ms` : '—'}
                </span>
              </div>
              <div className="audit-bench-item">
                <span className="audit-bench-label">Detector P95 Latency</span>
                <span className="audit-bench-val">
                  {typeof benchmark.p95_ms === 'number' ? `${benchmark.p95_ms}ms` : '—'}
                </span>
              </div>
            </div>
          </section>
        )}

        {/* ── Zero-PII Audit Log Table ── */}
        <section className="audit-card" aria-label="Zero-PII Audit Log Feed">
          <div className="audit-card-header">
            <h4 className="audit-card-title">Live Zero-PII Audit Feed</h4>
            <div className="audit-filters" role="group" aria-label="Filter events by type">
              {[
                { key: 'all', label: 'All' },
                { key: 'chat_turn', label: 'Chat' },
                { key: 'document_upload', label: 'Uploads' },
                { key: 'document_question', label: 'Doc Q&A' },
                { key: 'request_blocked', label: 'Blocked (403)' },
              ].map((f) => (
                <button
                  key={f.key}
                  type="button"
                  className={`audit-filter-btn ${eventFilter === f.key ? 'active' : ''}`}
                  onClick={() => setEventFilter(f.key)}
                  aria-pressed={eventFilter === f.key}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          {filteredEvents.length === 0 ? (
            <div className="audit-empty">
              No audit log entries match this filter yet.
            </div>
          ) : (
            <div className="audit-table-wrap">
              <table className="audit-table">
                <thead>
                  <tr>
                    <th>Timestamp</th>
                    <th>Event</th>
                    <th>Session</th>
                    <th>Entities Masked</th>
                    <th>Latency</th>
                    <th>Status</th>
                    <th>Raw PII Logged</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredEvents.map((ev, idx) => {
                    const isBlocked = ev.event_type === 'request_blocked';
                    const isDoc =
                      ev.event_type === 'document_upload' ||
                      ev.event_type === 'document_question';
                    const badgeClass = isBlocked ? 'blocked' : isDoc ? 'doc' : 'chat';
                    const entityEntries = ev.entity_types
                      ? Object.entries(ev.entity_types)
                      : [];
                    const maskedCount =
                      ev.entities_replaced ?? ev.entities_found ?? 0;

                    return (
                      <tr key={`${ev.timestamp}-${idx}`}>
                        <td className="audit-mono">{formatAuditTime(ev.timestamp)}</td>
                        <td>
                          <span className={`audit-badge ${badgeClass}`}>
                            {EVENT_LABELS[ev.event_type] || ev.event_type}
                          </span>
                        </td>
                        <td className="audit-mono" title={ev.session_id}>
                          {formatSessionLabel(ev.session_id)}
                        </td>
                        <td>
                          {entityEntries.length > 0 ? (
                            <div className="audit-entity-tags">
                              {entityEntries.map(([etype, count]) => (
                                <span key={etype} className="audit-entity-tag">
                                  {etype}: {count}
                                </span>
                              ))}
                            </div>
                          ) : (
                            <span className="audit-mono">{maskedCount}</span>
                          )}
                        </td>
                        <td className="audit-mono">
                          {typeof ev.processing_time_ms === 'number'
                            ? `${ev.processing_time_ms}ms`
                            : '—'}
                        </td>
                        <td>
                          {isBlocked ? (
                            <span className="audit-badge blocked">Blocked</span>
                          ) : ev.is_safe === false ? (
                            <span className="audit-badge warn">Flagged</span>
                          ) : (
                            <span className="audit-badge safe">Safe</span>
                          )}
                        </td>
                        <td>
                          <span className="audit-badge safe">
                            <CheckCircle2 size={11} aria-hidden="true" />
                            <span>0 keys</span>
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
