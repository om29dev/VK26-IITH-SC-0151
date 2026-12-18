/**
 * The assistant, docked beside the page. It takes its own column, so the page
 * narrows instead of being covered, and it knows what is on screen.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Send, Square, Trash2, X } from 'lucide-react';
import type { ActiveView } from '../layout/Sidebar';
import { MarkdownContent } from './MarkdownContent';
import { apiFetch } from '../../api/client';
import { nodeLabel, useNodes } from '../../state/nodes';
import { runAction, streamChat, type ActionState, type ChatTurn } from './chatClient';
import './assistant.css';

interface AssistantPanelProps {
  onClose: () => void;
  page: ActiveView;
  nodeUid: number | null;
}

const HISTORY_KEY = 'niriksha.chat';
const WIDTH_KEY = 'niriksha.chat-width';
const MIN_WIDTH = 300;
const MAX_WIDTH = 640;
const SUGGESTIONS = ['What needs attention right now?', 'Summarise the open alerts', 'Which nodes are not reporting?'];

const loadTurns = (): ChatTurn[] => {
  try {
    const stored = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? '[]');
    return Array.isArray(stored) ? stored : [];
  } catch {
    return [];
  }
};

const clampWidth = (width: number) => Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, width));

export const AssistantPanel: React.FC<AssistantPanelProps> = ({ onClose, page, nodeUid }) => {
  useNodes(); // the context line follows renumbering
  const [turns, setTurns] = useState<ChatTurn[]>(loadTurns);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [working, setWorking] = useState<string | null>(null);
  const [status, setStatus] = useState<{ model: string; online: boolean } | null>(null);
  const [width, setWidth] = useState(() => clampWidth(Number(localStorage.getItem(WIDTH_KEY)) || 380));
  const abortRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // While an emergency dialog is open, Escape belongs to it (acknowledge), not to the panel
      if (e.key === 'Escape' && !document.querySelector('[role="alertdialog"]')) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await apiFetch(`/api/ai/status`);
        const json = await res.json();
        if (!cancelled) setStatus(json);
      } catch {
        if (!cancelled) setStatus(null);
      }
    })();
    return () => {
      cancelled = true;
      abortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(turns.slice(-40)));
    endRef.current?.scrollIntoView?.({ block: 'end' });
  }, [turns]);

  useEffect(() => {
    localStorage.setItem(WIDTH_KEY, String(width));
  }, [width]);

  /** Applies a change to the reply currently being written. */
  const patchReply = (change: (turn: ChatTurn) => ChatTurn) =>
    setTurns((prev) => (prev.length ? [...prev.slice(0, -1), change(prev[prev.length - 1])] : prev));

  const send = async (text: string) => {
    const message = text.trim();
    if (!message || busy) return;
    const history = turns.filter((t) => t.content).slice(-10).map((t) => ({ role: t.role, content: t.content }));
    setTurns((prev) => [...prev, { role: 'user', content: message }, { role: 'assistant', content: '' }]);
    setDraft('');
    setBusy(true);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      await streamChat(
        { message, history, active_pole: nodeUid, page },
        (event) => {
          if (event.type === 'token') {
            setWorking(null);
            patchReply((t) => ({ ...t, content: t.content + event.text }));
          } else if (event.type === 'tool') {
            setWorking(event.name.replace(/_/g, ' '));
          } else if (event.type === 'action') {
            patchReply((t) => ({ ...t, actions: [...(t.actions ?? []), { ...event.action, state: 'pending' }] }));
          } else if (event.type === 'error') {
            patchReply((t) => ({ ...t, content: t.content || event.message }));
          } else {
            patchReply((t) => ({ ...t, engine: event.engine }));
          }
        },
        controller.signal
      );
    } catch {
      patchReply((t) => ({ ...t, content: t.content || (controller.signal.aborted ? 'Stopped.' : 'The backend is not reachable.') }));
    } finally {
      setBusy(false);
      setWorking(null);
    }
  };

  const setActionState = (turnIndex: number, id: string, state: ActionState) =>
    setTurns((prev) =>
      prev.map((t, i) => (i === turnIndex ? { ...t, actions: t.actions?.map((a) => (a.id === id ? { ...a, state } : a)) } : t))
    );

  const startResize = (event: React.PointerEvent) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = width;
    const move = (e: PointerEvent) => setWidth(clampWidth(startWidth + startX - e.clientX));
    const stop = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
  };

  return (
    <aside className="nk-assistant" style={{ width }} aria-label="Assistant">
      <div
        className="nk-assistant__resize"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize the assistant"
        tabIndex={0}
        onPointerDown={startResize}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft') setWidth((w) => clampWidth(w + 20));
          if (e.key === 'ArrowRight') setWidth((w) => clampWidth(w - 20));
        }}
      />

      <header className="nk-assistant__head">
        <div>
          <h2>Assistant</h2>
          <p>
            Looking at the {page} page{nodeUid !== null ? `, ${nodeLabel(nodeUid)}` : ''}
          </p>
        </div>
        <button type="button" className="nk-icon-btn" aria-label="Clear the conversation" title="Clear the conversation" onClick={() => setTurns([])} disabled={busy}>
          <Trash2 size={16} />
        </button>
        <button type="button" className="nk-icon-btn" aria-label="Close the assistant" title="Close" onClick={onClose}>
          <X size={18} />
        </button>
      </header>

      {status && !status.online && (
        <p className="nk-assistant__notice" role="status">
          The assistant model is not set up. Until it is, replies come from the built-in rules.
        </p>
      )}

      <div className="nk-assistant__log" aria-live="polite">
        {turns.length === 0 && (
          <div className="nk-assistant__empty">
            <p>Ask about readings, alerts, forecasts or the site. Changes happen only after you confirm them.</p>
            {SUGGESTIONS.map((s) => (
              <button key={s} type="button" className="nk-btn-secondary" onClick={() => send(s)}>
                {s}
              </button>
            ))}
          </div>
        )}

        {turns.map((turn, index) => (
          <div key={index} className={`nk-assistant__turn nk-assistant__turn--${turn.role}`}>
            {turn.content && <MarkdownContent content={turn.content} isUser={turn.role === 'user'} />}
            {turn.actions?.map((action) => (
              <div key={action.id} className="nk-assistant__action">
                <strong>{action.label}</strong>
                {action.state === 'pending' ? (
                  <div>
                    <button
                      type="button"
                      className="nk-btn"
                      style={{ height: '30px', padding: '0 14px', fontSize: '12.5px' }}
                      onClick={async () => {
                        setActionState(index, action.id, 'running');
                        setActionState(index, action.id, (await runAction(action)) ? 'done' : 'failed');
                      }}
                    >
                      Confirm
                    </button>
                    <button type="button" className="nk-btn-secondary" style={{ height: '30px' }} onClick={() => setActionState(index, action.id, 'dismissed')}>
                      Dismiss
                    </button>
                  </div>
                ) : (
                  <span className="nk-muted">
                    {{ running: 'Working', done: 'Done', failed: 'That did not work', dismissed: 'Dismissed' }[action.state]}
                  </span>
                )}
              </div>
            ))}
            {turn.engine && <small>{turn.engine}</small>}
          </div>
        ))}

        {busy && <p className="nk-muted">{working ? `Checking: ${working}` : 'Thinking'}</p>}
        <div ref={endRef} />
      </div>

      <form
        className="nk-assistant__input"
        onSubmit={(e) => {
          e.preventDefault();
          send(draft);
        }}
      >
        <textarea
          aria-label="Message"
          placeholder="Ask about your site"
          rows={2}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              send(draft);
            }
          }}
        />
        {busy ? (
          <button type="button" className="nk-btn" aria-label="Stop" onClick={() => abortRef.current?.abort()}>
            <Square size={16} />
          </button>
        ) : (
          <button type="submit" className="nk-btn" aria-label="Send" disabled={!draft.trim()}>
            <Send size={16} />
          </button>
        )}
      </form>
    </aside>
  );
};
