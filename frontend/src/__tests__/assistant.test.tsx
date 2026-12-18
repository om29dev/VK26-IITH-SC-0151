import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AssistantPanel } from '../components/assistant/AssistantPanel';
import { runAction, streamChat, type ChatEvent } from '../components/assistant/chatClient';
import { setLayout } from '../state/nodes';
import { makeLayout, stubFetch } from './helpers';

const ndjson = (events: ChatEvent[]) => new Response(events.map((e) => JSON.stringify(e)).join('\n'), { status: 200 });

const proposal = { id: 'action-1', label: 'Resolve alert 1', method: 'POST', path: '/api/alerts/1/resolve', body: {} };

const ask = (text: string) => {
  fireEvent.change(screen.getByLabelText('Message'), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
};

const open = () => render(<AssistantPanel onClose={() => {}} page="alerts" nodeUid={2} />);

describe('assistant panel', () => {
  beforeEach(() => setLayout(makeLayout()));

  it('knows the page and node, and says when the model is offline', async () => {
    stubFetch({ '/api/ai/status': { model: '', online: false } });
    open();
    expect(screen.getByText('Looking at the alerts page, Node 2')).toBeTruthy();
    expect(await screen.findByText(/assistant model is not set up/)).toBeTruthy();
  });

  it('streams a reply and sends a proposal only after Confirm', async () => {
    const fetchMock = stubFetch({
      '/api/ai/status': { model: 'm', online: true },
      '/api/ai/chat': () =>
        ndjson([
          { type: 'tool', name: 'get_alerts' },
          { type: 'token', text: 'Ready ' },
          { type: 'token', text: 'now.' },
          { type: 'action', action: proposal },
          { type: 'done', engine: 'Bedrock (m)' }
        ]),
      '/api/alerts/1/resolve': { status: 'success' }
    });
    open();
    ask('resolve alert 1');
    expect(await screen.findByText('Bedrock (m)')).toBeTruthy();
    expect(screen.getByText('Ready now.')).toBeTruthy();
    const resolved = () => fetchMock.mock.calls.filter(([url]) => String(url).includes('/resolve'));
    expect(resolved()).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByText('Done')).toBeTruthy();
    expect(resolved()).toHaveLength(1);
  });

  it('can dismiss a proposal and reports one that fails', async () => {
    stubFetch({
      '/api/ai/chat': () => ndjson([{ type: 'action', action: proposal }, { type: 'action', action: { ...proposal, id: 'action-2' } }])
    });
    open();
    ask('two things');
    const dismiss = await screen.findAllByRole('button', { name: 'Dismiss' });
    fireEvent.click(dismiss[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByText('That did not work')).toBeTruthy();
    expect(screen.getByText('Dismissed')).toBeTruthy();
  });

  it('keeps the conversation, and clears it on request', async () => {
    stubFetch({ '/api/ai/chat': () => ndjson([{ type: 'error', message: 'Could not finish.' }]) });
    const first = open();
    fireEvent.click(screen.getByRole('button', { name: 'Summarise the open alerts' }));
    expect(await screen.findByText('Could not finish.')).toBeTruthy();
    first.unmount();
    open();
    expect(screen.getByText('Could not finish.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clear the conversation' }));
    expect(screen.queryByText('Could not finish.')).toBeNull();
  });

  it('says when the backend is unreachable and survives bad stored history', async () => {
    localStorage.setItem('niriksha.chat', '{nonsense');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('down')));
    open();
    fireEvent.keyDown(screen.getByLabelText('Message'), { key: 'Enter' });
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'hello' } });
    fireEvent.keyDown(screen.getByLabelText('Message'), { key: 'Enter' });
    expect(await screen.findByText('The backend is not reachable.')).toBeTruthy();
  });

  it('can be stopped while answering', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init?: RequestInit) =>
        new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))))
      )
    );
    open();
    ask('long question');
    fireEvent.click(await screen.findByRole('button', { name: 'Stop' }));
    expect(await screen.findByText('Stopped.')).toBeTruthy();
  });

  it('resizes by keyboard and pointer within limits, and closes', () => {
    stubFetch({});
    const onClose = vi.fn();
    render(<AssistantPanel onClose={onClose} page="dashboard" nodeUid={null} />);
    const panel = screen.getByRole('complementary', { name: 'Assistant' });
    const handle = screen.getByRole('separator', { name: 'Resize the assistant' });
    fireEvent.keyDown(handle, { key: 'ArrowLeft' });
    expect(panel.style.width).toBe('400px');
    fireEvent.keyDown(handle, { key: 'ArrowRight' });
    expect(panel.style.width).toBe('380px');
    fireEvent.pointerDown(handle, { clientX: 500 });
    fireEvent(window, new MouseEvent('pointermove', { clientX: -500 }));
    fireEvent(window, new MouseEvent('pointerup'));
    expect(panel.style.width).toBe('640px');
    expect(localStorage.getItem('niriksha.chat-width')).toBe('640');
    fireEvent.click(screen.getByRole('button', { name: 'Close the assistant' }));
    expect(onClose).toHaveBeenCalled();
  });
});

describe('assistant requests', () => {
  it('reads events split across chunks and rejects a failed request', async () => {
    const encoder = new TextEncoder();
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode('{"type":"token","te'));
        controller.enqueue(encoder.encode('xt":"a"}\n\n{"type":"done","engine":"e"}'));
        controller.close();
      }
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(body)).mockResolvedValue(new Response('', { status: 500 })));
    const seen: ChatEvent[] = [];
    const request = { message: 'm', history: [], active_pole: null, page: 'dashboard' };
    await streamChat(request, (e) => seen.push(e), new AbortController().signal);
    expect(seen.map((e) => e.type)).toEqual(['token', 'done']);
    await expect(streamChat(request, () => {}, new AbortController().signal)).rejects.toThrow('500');
  });

  it('only ever calls this backend', async () => {
    const fetchMock = stubFetch({});
    expect(await runAction({ ...proposal, path: 'https://elsewhere.example/api' })).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('down')));
    await waitFor(async () => expect(await runAction(proposal)).toBe(false));
  });
});
