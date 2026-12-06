"""
gateway/audit.py — Security Audit Logging Module
===================================================

Records security events in structured JSON-Lines format.

Strict Privacy Guarantees:
- NEVER logs raw prompts or LLM responses.
- NEVER logs raw PII values or vault mappings.
- Logs ONLY: timestamps, session IDs, turn numbers, entity types,
  counts, processing latency, and inspection safety decisions.

Usage:
    from gateway.audit import AuditLogger

    audit = AuditLogger("logs/audit.jsonl")
    audit.log_event(
        event_type="chat_turn",
        session_id="s1",
        data={
            "turn": 1,
            "entities_found": 2,
            "entity_types": {"PERSON": 1, "EMAIL_ADDRESS": 1},
            "processing_time_ms": 145.2,
            "is_safe": True,
        }
    )
"""

from __future__ import annotations

import json
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional


class AuditLogger:
    """
    Thread-safe structured audit logger writing JSON lines.
    Ensures no PII is ever recorded.
    """

    # Disallowed keys to prevent accidental PII leakage in audit data
    FORBIDDEN_KEYS = {
        "text", "prompt", "message", "reply", "response",
        "original_value", "pii", "mapping", "mappings", "raw"
    }

    def __init__(self, log_path: str | Path = "logs/audit.jsonl"):
        self.log_path = Path(log_path)
        self._lock = threading.Lock()
        self._memory_events: list[dict[str, Any]] = []
        if self.log_path != Path(":memory:"):
            self.log_path.parent.mkdir(parents=True, exist_ok=True)

    def log_event(
        self,
        event_type: str,
        session_id: str,
        data: Optional[dict[str, Any]] = None,
    ) -> dict[str, Any]:
        """
        Record an audit event.

        Parameters
        ----------
        event_type : str
            Event classification (e.g. 'chat_turn', 'pii_detected', 'session_cleared').
        session_id : str
            Identifier of the session.
        data : dict | None
            Metadata about the event (counts, latency, entity types).
        """
        payload = data or {}

        # Safety check: reject any keys that could hold raw content
        for key in payload:
            if key.lower() in self.FORBIDDEN_KEYS:
                raise ValueError(
                    f"Audit security violation: key '{key}' is forbidden in audit logs."
                )

        record = {
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "event_type": event_type,
            "session_id": session_id,
            **payload,
        }

        if self.log_path == Path(":memory:"):
            with self._lock:
                self._memory_events.append(record)
        else:
            line = json.dumps(record) + "\n"
            with self._lock:
                with open(self.log_path, "a", encoding="utf-8") as f:
                    f.write(line)

        return record

    def read_events(self, session_id: Optional[str] = None) -> list[dict[str, Any]]:
        """Read recorded audit events (optionally filtered by session)."""
        if self.log_path == Path(":memory:"):
            with self._lock:
                events = list(self._memory_events)
            if session_id is None:
                return events
            return [e for e in events if e.get("session_id") == session_id]

        if not self.log_path.exists():
            return []

        events = []
        with self._lock:
            with open(self.log_path, "r", encoding="utf-8") as f:
                for line in f:
                    if not line.strip():
                        continue
                    try:
                        record = json.loads(line)
                        if session_id is None or record.get("session_id") == session_id:
                            events.append(record)
                    except json.JSONDecodeError:
                        continue
        return events

    def get_analytics(
        self,
        limit: int = 50,
        session_prefix: Optional[str] = None,
        user_id: Optional[str] = None,
    ) -> dict[str, Any]:
        """
        Aggregate zero-PII security analytics and recent audit feed.

        Never exposes raw prompt/response keys (strips FORBIDDEN_KEYS defensively).
        """
        events = self.read_events()
        if session_prefix or user_id:
            events = [
                e for e in events
                if (session_prefix and str(e.get("session_id", "")).startswith(session_prefix))
                or (user_id and e.get("user_id") == user_id)
            ]

        scan_types = {"chat_turn", "document_upload", "document_question", "request_blocked"}
        total_prompts_scanned = 0
        total_pii_masked = 0
        total_entities_detected = 0
        policy_blocks = 0
        latencies: list[float] = []
        entity_totals: dict[str, int] = {}

        sanitized_events: list[dict[str, Any]] = []

        for record in events:
            ev_type = str(record.get("event_type", "unknown"))
            if ev_type in scan_types:
                total_prompts_scanned += 1

            if ev_type == "request_blocked":
                policy_blocks += 1

            found = int(record.get("entities_found", 0) or 0)
            replaced = record.get("entities_replaced")
            total_entities_detected += found

            if ev_type in ("chat_turn", "document_upload", "document_question"):
                total_pii_masked += int(replaced if replaced is not None else found)

            proc_ms = record.get("processing_time_ms")
            if isinstance(proc_ms, (int, float)):
                latencies.append(float(proc_ms))

            ev_entity_types = record.get("entity_types")
            if isinstance(ev_entity_types, dict):
                for etype, count in ev_entity_types.items():
                    if isinstance(count, (int, float)):
                        entity_totals[str(etype)] = entity_totals.get(str(etype), 0) + int(count)

            # Defensive strip of any forbidden keys before surfacing to UI
            safe_record = {
                k: v for k, v in record.items()
                if str(k).lower() not in self.FORBIDDEN_KEYS
            }
            sanitized_events.append(safe_record)

        avg_latency_ms = round(sum(latencies) / len(latencies), 1) if latencies else 0.0

        total_type_hits = sum(entity_totals.values())
        entity_breakdown = [
            {
                "entity_type": etype,
                "count": count,
                "percentage": round((count / total_type_hits) * 100, 1) if total_type_hits > 0 else 0.0,
            }
            for etype, count in sorted(
                entity_totals.items(), key=lambda item: (-item[1], item[0])
            )
        ]

        # Return newest events first, capped at limit
        recent_events = list(reversed(sanitized_events[-limit:])) if limit > 0 else []

        return {
            "total_prompts_scanned": total_prompts_scanned,
            "total_pii_masked": total_pii_masked,
            "total_entities_detected": total_entities_detected,
            "policy_blocks": policy_blocks,
            "avg_latency_ms": avg_latency_ms,
            "entity_breakdown": entity_breakdown,
            "recent_events": recent_events,
            "total_log_entries": len(sanitized_events),
            "forbidden_keys_blocked": sorted(self.FORBIDDEN_KEYS),
        }
