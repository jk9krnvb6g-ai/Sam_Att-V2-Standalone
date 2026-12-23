/**
 * ============================================================================
 * Real-Time Automation Workflow SSE Client Hook (with Controlled Fallback)
 * File: frontend/src/hooks/useAutomationEventStream.ts
 * ============================================================================
 * Master Hotfix #03 — Phase 3:
 * - Connects to `/api/Sam_Att/automation/events/stream` via authenticated fetch
 *   streaming (HttpOnly cookie + CSRF + in-memory Bearer fallback).
 * - Maintains monotonic sequence deduplication (`lastSequence`), live heartbeat
 *   tracking, stale connection detection, bounded reconnect backoff, and
 *   controlled 15s polling fallback ONLY when SSE is unavailable and the tab is
 *   visible (`document.visibilityState === 'visible'`).
 * - Always cleans up `AbortController` and timers cleanly on unmount.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { apiRequest, getAuthRequestHeaders } from '../services/api';
import { isPreviewModeActive } from '../services/previewSandbox';

export type StreamConnectionMode =
  | 'CONNECTING'
  | 'SSE_LIVE'
  | 'RECONNECTING'
  | 'POLLING_FALLBACK'
  | 'STALE'
  | 'DISCONNECTED';

export interface WorkflowEventItem {
  eventId: string;
  sequence: number;
  eventType: string;
  jobId: string;
  ruleKey: string;
  stageId: string | null;
  stageLabel: string | null;
  status: string;
  timestamp: string;
  durationMs: number | null;
  itemCount: number | null;
  errorCode: string | null;
  summary: string | null;
}

interface UseAutomationEventStreamOptions {
  enabled: boolean;
  maxEvents?: number;
  onEvent?: (evt: WorkflowEventItem) => void;
}

interface UseAutomationEventStreamResult {
  events: WorkflowEventItem[];
  connectionMode: StreamConnectionMode;
  lastSequence: number;
  lastHeartbeatAt: string | null;
  isStale: boolean;
  reconnectAttempts: number;
  forceReconnect: () => void;
}

const HEARTBEAT_STALE_MS = 38_000;
const FALLBACK_POLL_INTERVAL_MS = 15_000;

export function useAutomationEventStream(
  options: UseAutomationEventStreamOptions
): UseAutomationEventStreamResult {
  const { enabled, maxEvents = 80, onEvent } = options;

  const [events, setEvents] = useState<WorkflowEventItem[]>([]);
  const [connectionMode, setConnectionMode] = useState<StreamConnectionMode>(
    enabled ? 'CONNECTING' : 'DISCONNECTED'
  );
  const [lastSequence, setLastSequence] = useState<number>(0);
  const [lastHeartbeatAt, setLastHeartbeatAt] = useState<string | null>(null);
  const [isStale, setIsStale] = useState<boolean>(false);
  const [reconnectAttempts, setReconnectAttempts] = useState<number>(0);
  const [reconnectNonce, setReconnectNonce] = useState<number>(0);

  const lastSeqRef = useRef<number>(0);
  const seenSeqRef = useRef<Set<number>>(new Set());
  const lastActivityMsRef = useRef<number>(Date.now());
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;

  const ingestEvents = useCallback(
    (incoming: WorkflowEventItem[]) => {
      if (!incoming.length) return;
      const fresh: WorkflowEventItem[] = [];
      for (const evt of incoming) {
        if (!evt || typeof evt.sequence !== 'number') continue;
        if (seenSeqRef.current.has(evt.sequence)) continue;
        seenSeqRef.current.add(evt.sequence);
        if (evt.sequence > lastSeqRef.current) {
          lastSeqRef.current = evt.sequence;
        }
        fresh.push(evt);
      }
      if (!fresh.length) return;
      fresh.sort((a, b) => a.sequence - b.sequence);
      setLastSequence(lastSeqRef.current);
      setEvents((prev) => {
        const merged = [...prev, ...fresh];
        return merged.slice(-maxEvents);
      });
      for (const item of fresh) {
        onEventRef.current?.(item);
      }
    },
    [maxEvents]
  );

  const forceReconnect = useCallback(() => {
    setReconnectAttempts(0);
    setReconnectNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!enabled) {
      setConnectionMode('DISCONNECTED');
      setIsStale(false);
      return;
    }

    let disposed = false;
    let activeController: AbortController | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let fallbackPollTimer: ReturnType<typeof setInterval> | null = null;
    let staleTimer: ReturnType<typeof setInterval> | null = null;
    let attemptCount = 0;

    const clearFallbackPolling = () => {
      if (fallbackPollTimer) {
        clearInterval(fallbackPollTimer);
        fallbackPollTimer = null;
      }
    };

    const pollOnce = async () => {
      if (disposed) return;
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
        return;
      }
      try {
        const data = await apiRequest<{
          items?: WorkflowEventItem[];
          latestSequence?: number;
          serverTime?: string;
        }>(`/automation/events?sinceSequence=${lastSeqRef.current}&limit=${maxEvents}`);
        if (disposed) return;
        lastActivityMsRef.current = Date.now();
        setIsStale(false);
        if (data.serverTime) setLastHeartbeatAt(data.serverTime);
        if (Array.isArray(data.items) && data.items.length > 0) {
          ingestEvents(data.items);
        }
      } catch {
        // Keep current mode; next poll or SSE retry will recover
      }
    };

    const startFallbackPolling = () => {
      clearFallbackPolling();
      setConnectionMode('POLLING_FALLBACK');
      void pollOnce();
      fallbackPollTimer = setInterval(() => {
        void pollOnce();
      }, FALLBACK_POLL_INTERVAL_MS);
    };

    const connectSse = async () => {
      if (disposed) return;
      if (activeController) {
        activeController.abort();
      }
      activeController = new AbortController();
      setConnectionMode(attemptCount === 0 ? 'CONNECTING' : 'RECONNECTING');

      try {
        const url = `/api/Sam_Att/automation/events/stream?sinceSequence=${lastSeqRef.current}`;
        const res = await fetch(url, {
          method: 'GET',
          credentials: 'include',
          headers: getAuthRequestHeaders({
            Accept: 'text/event-stream',
            'Cache-Control': 'no-cache',
          }),
          signal: activeController.signal,
        });

        if (!res.ok || !res.body) {
          throw new Error(`SSE_HTTP_${res.status}`);
        }

        clearFallbackPolling();
        attemptCount = 0;
        setReconnectAttempts(0);
        setConnectionMode('SSE_LIVE');
        lastActivityMsRef.current = Date.now();
        setIsStale(false);

        const reader = res.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buffer = '';
        let currentEventName = 'message';
        let currentDataLines: string[] = [];

        const flushFrame = () => {
          if (!currentDataLines.length) {
            currentEventName = 'message';
            return;
          }
          const rawData = currentDataLines.join('\n').trim();
          currentDataLines = [];
          const eventName = currentEventName;
          currentEventName = 'message';

          if (!rawData) return;
          lastActivityMsRef.current = Date.now();
          setIsStale(false);

          try {
            const parsed = JSON.parse(rawData);
            if (eventName === 'heartbeat' || eventName === 'connected') {
              if (parsed.timestamp) setLastHeartbeatAt(String(parsed.timestamp));
              if (Array.isArray(parsed.recentEvents)) {
                ingestEvents(parsed.recentEvents as WorkflowEventItem[]);
              }
              return;
            }
            if (eventName === 'workflow' && parsed && typeof parsed.sequence === 'number') {
              ingestEvents([parsed as WorkflowEventItem]);
            }
          } catch {
            // Ignore malformed SSE comment/frame safely
          }
        };

        while (!disposed) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() ?? '';

          for (const line of lines) {
            if (line === '') {
              flushFrame();
              continue;
            }
            if (line.startsWith(':')) {
              lastActivityMsRef.current = Date.now();
              setIsStale(false);
              continue;
            }
            if (line.startsWith('event:')) {
              currentEventName = line.slice(6).trim();
            } else if (line.startsWith('data:')) {
              currentDataLines.push(line.slice(5).trim());
            }
          }
        }
      } catch {
        if (disposed) return;
      }

      if (disposed) return;

      attemptCount += 1;
      setReconnectAttempts(attemptCount);

      // After 2 failed SSE attempts, activate controlled polling fallback while continuing gentle reconnect
      if (attemptCount >= 2) {
        startFallbackPolling();
      } else {
        setConnectionMode('RECONNECTING');
      }

      const backoffMs = Math.min(30_000, 1500 * Math.pow(2, Math.min(attemptCount - 1, 4)));
      reconnectTimer = setTimeout(() => {
        if (!disposed) {
          void connectSse();
        }
      }, backoffMs);
    };

    staleTimer = setInterval(() => {
      if (disposed) return;
      if (Date.now() - lastActivityMsRef.current > HEARTBEAT_STALE_MS) {
        setIsStale(true);
        setConnectionMode((prev) => (prev === 'SSE_LIVE' ? 'STALE' : prev));
      }
    }, 5_000);

    // In Preview Sandbox mode, avoid calling raw SSE backend endpoint and use controlled polling via apiRequest
    if (isPreviewModeActive()) {
      startFallbackPolling();
    } else {
      // Seed initial recent events immediately so UI is populated without waiting
      void pollOnce();
      void connectSse();
    }

    return () => {
      disposed = true;
      if (activeController) activeController.abort();
      if (reconnectTimer) clearTimeout(reconnectTimer);
      clearFallbackPolling();
      if (staleTimer) clearInterval(staleTimer);
    };
  }, [enabled, ingestEvents, maxEvents, reconnectNonce]);

  return {
    events,
    connectionMode,
    lastSequence,
    lastHeartbeatAt,
    isStale,
    reconnectAttempts,
    forceReconnect,
  };
}
