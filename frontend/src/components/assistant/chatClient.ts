/** Talks to the assistant endpoint, which answers as newline delimited JSON events. */
import { apiFetch } from '../../api/client';

export interface ProposedAction {
  id: string;
  label: string;
  method: string;
  path: string;
  body: unknown;
}

export type ActionState = 'pending' | 'running' | 'done' | 'failed' | 'dismissed';

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
  engine?: string;
  actions?: Array<ProposedAction & { state: ActionState }>;
}

export type ChatEvent =
  | { type: 'token'; text: string }
  | { type: 'tool'; name: string }
  | { type: 'action'; action: ProposedAction }
  | { type: 'error'; message: string }
  | { type: 'done'; engine: string };

export interface ChatRequestBody {
  message: string;
  history: Array<{ role: string; content: string }>;
  active_pole: number | null;
  page: string;
}

export async function streamChat(body: ChatRequestBody, onEvent: (event: ChatEvent) => void, signal: AbortSignal) {
  const res = await apiFetch(`/api/ai/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal
  });
  if (!res.ok || !res.body) throw new Error(`Assistant request failed with ${res.status}`);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffered = '';
  const emit = (line: string) => {
    if (line.trim()) onEvent(JSON.parse(line) as ChatEvent);
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffered += decoder.decode(value, { stream: true });
    const lines = buffered.split('\n');
    buffered = lines.pop() ?? '';
    lines.forEach(emit);
  }
  emit(buffered);
}

/** Runs an action the operator confirmed. Only the backend's own API can be called. */
export async function runAction(action: ProposedAction): Promise<boolean> {
  if (!action.path.startsWith('/api/')) return false;
  try {
    const res = await apiFetch(`${action.path}`, {
      method: action.method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(action.body)
    });
    return res.ok;
  } catch {
    return false;
  }
}
