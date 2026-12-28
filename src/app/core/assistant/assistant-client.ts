import { ClientToolRegistry, ToolOutcome } from './client-tools';
import {
  AssistantEvent,
  AssistantEvents,
  AssistantStatus,
  ClientToolResult,
  ConversationItem,
  ConversationOpened,
  ConversationView,
  EVENT_NAMES,
  OpenConversation,
  StartTurn,
} from './protocol';

// The client of the assistant's protocol, copied from `blueprint-admin`'s
// `src/Admin.Web/src/app/assistant/assistant-client.ts`; client-architecture.md
// §19 lists what differs here. It knows nothing of the shop or of Angular, so
// its two outside calls are parameters, which `assistant-transport.ts` supplies.
// A design § is the AI assistant design's.

/** The part of EventSource the client uses, so a test or a transport can stand in for it. */
export interface EventSourceLike {
  readonly readyState: number;
  addEventListener(type: string, listener: (event: MessageEvent) => void): void;
  close(): void;
}

/** EventSource's CLOSED: the source has given up and will not reconnect. */
export const STREAM_CLOSED = 2;

/** `fetch`'s shape, which is all the client asks of a transport for its requests. */
export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** A problem the host answered, its status and RFC 9457 title kept for the caller to word. */
export class AssistantProblem extends Error {
  constructor(
    readonly status: number,
    readonly title: string,
    readonly detail: string | null,
  ) {
    super(detail ?? title);
  }
}

/** The assistant's resources over a `fetch` and an EventSource. */
export class AssistantClient {
  constructor(
    private readonly base: string,
    private readonly http: Fetch,
    private readonly openStream: (url: string) => EventSourceLike = (url) => new EventSource(url),
  ) {}

  /** The status, or null when the host could not say (a host without the route, a failure). */
  async status(): Promise<AssistantStatus | null> {
    try {
      const response = await this.http(this.base);
      return response.ok ? ((await response.json()) as AssistantStatus) : null;
    } catch {
      return null;
    }
  }

  async open(request: OpenConversation): Promise<string> {
    const response = await this.post('/conversations', request);
    return ((await response.json()) as ConversationOpened).id;
  }

  /** The conversation as the client shows it, or null when the host no longer holds it. */
  async read(id: string): Promise<ConversationView | null> {
    const response = await this.http(this.conversation(id));
    if (response.status === 404) return null;
    if (!response.ok) throw await problem(response);
    return (await response.json()) as ConversationView;
  }

  /** Starts a turn: `running` when one already runs (409), `gone` when the host forgot it. */
  async send(id: string, turn: StartTurn): Promise<'started' | 'running' | 'gone'> {
    const response = await this.http(`${this.conversation(id)}/turns`, json('POST', turn));
    if (response.status === 409) return 'running';
    if (response.status === 404) return 'gone';
    if (!response.ok) throw await problem(response);
    return 'started';
  }

  async answer(id: string, result: ClientToolResult): Promise<void> {
    // A 404 is a call the host already gave up on (its timeout, a cancel):
    // there is nothing left to tell it. With a deadline, because client calls
    // are answered one after another, so one POST that hangs would hold the
    // rest.
    const response = await this.http(`${this.conversation(id)}/tool-results`, {
      ...json('POST', result),
      signal: AbortSignal.timeout(POST_TIMEOUT_MS),
    });
    if (!response.ok && response.status !== 404) throw await problem(response);
  }

  async cancel(id: string): Promise<void> {
    // With a deadline: a Stop that hangs would otherwise say nothing.
    const response = await this.http(`${this.conversation(id)}/cancel`, {
      method: 'POST',
      signal: AbortSignal.timeout(POST_TIMEOUT_MS),
    });
    // A 404 is a conversation the host no longer holds, so nothing is left to
    // stop; any other refusal left the turn running.
    if (!response.ok && response.status !== 404) throw await problem(response);
  }

  async forget(id: string): Promise<void> {
    await this.http(this.conversation(id), { method: 'DELETE' });
  }

  /**
   * Follows the events after `afterId`, and returns the close. The source
   * reconnects on its own; `onLost` runs only once it has given up, and
   * `HttpEventSource` says on which answers.
   */
  follow(id: string, afterId: number, onEvent: (event: AssistantEvent) => void, onLost: () => void): () => void {
    const source = this.openStream(`${this.conversation(id)}/events?after=${afterId}`);
    for (const name of EVENT_NAMES) {
      source.addEventListener(name, (e: MessageEvent) => {
        // The protocol's `error` shares its name with EventSource's own, which
        // a dropped connection fires with no data; only an event the host
        // sent carries any.
        if (typeof e.data !== 'string') return;
        // A throw here would drop the later frames of the same chunk, so a
        // frame that is not JSON is skipped; the read as a turn ends repairs
        // the items.
        let data: unknown;
        try {
          data = JSON.parse(e.data);
        } catch {
          return;
        }
        onEvent({ name, data, id: Number(e.lastEventId) } as AssistantEvent);
      });
    }
    source.addEventListener('error', () => {
      if (source.readyState === STREAM_CLOSED) onLost();
    });
    return () => source.close();
  }

  private conversation(id: string): string {
    return `${this.base}/conversations/${encodeURIComponent(id)}`;
  }

  private async post(path: string, body: unknown): Promise<Response> {
    const response = await this.http(`${this.base}${path}`, json('POST', body));
    if (!response.ok) throw await problem(response);
    return response;
  }
}

/** How long the host is given to take a tool's answer or a cancel before the client gives up. */
const POST_TIMEOUT_MS = 15_000;

function json(method: string, body: unknown): RequestInit {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

async function problem(response: Response): Promise<AssistantProblem> {
  try {
    const body = (await response.json()) as { title?: string; detail?: string };
    return new AssistantProblem(response.status, body.title ?? response.statusText, body.detail ?? null);
  } catch {
    return new AssistantProblem(response.status, response.statusText, null);
  }
}

/** Why the last action failed, as a code the client words, with the host's detail if any. */
export interface ConversationProblem {
  readonly code: 'turn-running' | 'failed' | 'provider' | 'gone' | 'stop-failed' | 'unreachable';
  readonly detail: string | null;
}

/** What a client shows of its one conversation. */
export interface ConversationState {
  readonly id: string | null;
  readonly items: readonly ConversationItem[];
  readonly running: boolean;
  readonly lastEventId: number;
  readonly problem: ConversationProblem | null;
}

export const EMPTY_CONVERSATION: ConversationState = {
  id: null,
  items: [],
  running: false,
  lastEventId: 0,
  problem: null,
};

/** Where a client keeps its conversation's id between reloads of one tab (design §5.5). */
export interface IdStore {
  get(): string | null;
  set(id: string | null): void;
}

/**
 * One conversation, as the client sees it (design §2, §5.1). Its stream is open
 * while it is visible, and while a turn runs, so a client tool is answered with
 * nothing on screen. Idle and hidden, it holds no stream and no timer.
 */
export class AssistantConversation {
  private state: ConversationState = EMPTY_CONVERSATION;
  private visible = false;
  private close: (() => void) | null = null;
  /**
   * Each client call seen: being run, taken by the host, or run with an outcome that
   * did not reach it, which goes out again when a read lists the call as waiting.
   */
  private readonly calls = new Map<string, 'running' | 'answered' | ToolOutcome>();
  /** The client calls being run, one after another. */
  private running: Promise<unknown> = Promise.resolve();
  /**
   * Bumped by each send, start-over and abandon, so a read or a send begun
   * before the latest bump writes nothing back.
   */
  private sends = 0;
  /** Bumped by each abandon: the host no longer admits who a conversation was opened for. */
  private abandons = 0;
  /** Bumped by each read `resume()` or `lost()` begins, so only the latest one answers. */
  private reads = 0;

  constructor(
    private readonly client: AssistantClient,
    private readonly tools: ClientToolRegistry,
    private readonly opening: () => OpenConversation,
    private readonly ids: IdStore,
    private readonly onChange: (state: ConversationState) => void,
  ) {}

  get current(): ConversationState {
    return this.state;
  }

  /** Redraws the tab's conversation, if the host still holds it, and follows a running turn. */
  async resume(): Promise<void> {
    const id = this.ids.get();
    if (!id) return;
    // An abandon, start-over or send since this began owns the conversation:
    // a read in flight at sign-out must not restore the customer's before it.
    const sent = this.sends;
    const read = ++this.reads;
    const latest = () => this.sends === sent && this.reads === read;
    // Only a 404 (read() answers null) says the host forgot it; a read that
    // throws (a 401 being renewed, a 5xx, no network) says nothing of the
    // kind, so the stored id stays for the next showing or reload to try again.
    let view: ConversationView | null;
    try {
      view = await this.client.read(id);
    } catch (e) {
      if (!latest()) return;
      this.update({
        ...this.state,
        problem: { code: 'unreachable', detail: e instanceof Error ? e.message : String(e) },
      });
      return;
    }
    if (!latest()) return;
    if (!view) {
      this.ids.set(null);
      // What an earlier try that failed said no longer holds: the host answered.
      if (this.state.problem) this.update({ ...this.state, problem: null });
      return;
    }
    this.update({
      id,
      items: view.items,
      running: view.running,
      lastEventId: view.lastEventId,
      problem: null,
    });
    this.settleStream();
    // The stream follows on after the read, so a call emitted before the
    // reload is answered from the read.
    for (const call of view.pendingCalls) this.run(call);
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    // Reopened after a read failed: read again, rather than follow a stream
    // that may stay silent and leave the alert standing. With no id here the
    // failed read was a reload's, and `lost()` would drop the stored id unread.
    if (visible && this.state.problem?.code === 'unreachable') {
      void (this.state.id === null ? this.resume() : this.lost());
      return;
    }
    this.settleStream();
  }

  /**
   * `hostOptions` ride with the turn (design §5.1), for the host's tools to read. False
   * when the text is not in the conversation, so that a client can give it back.
   */
  async send(
    text: string,
    context: Readonly<Record<string, unknown>> | null,
    locale: string,
    hostOptions: Readonly<Record<string, unknown>> | null = null,
  ): Promise<boolean> {
    if (this.state.running || text.trim() === '') return false;
    const sent = ++this.sends;
    // A start-over or an abandon since this began owns the conversation:
    // nothing this send learns afterwards may be written back over it.
    const current = () => this.sends === sent;
    const asked: ConversationItem = { kind: 'operator', text };
    this.update({ ...this.state, items: [...this.state.items, asked], running: true, problem: null });
    try {
      // An id stored and not shown is a reload's whose read failed or is still out: the
      // conversation is there, and opening another would drop it from sight.
      const stored = this.state.id === null ? this.ids.get() : null;
      if (stored !== null && !(await this.reopen(stored, sent, asked))) return true;
      let id = this.state.id ?? (await this.openNew(sent));
      if (id === null) return true;
      this.settleStream();
      let outcome = await this.client.send(id, { text, context, locale, hostOptions });
      if (!current()) return true;
      if (outcome === 'gone') {
        // The host was restarted, or forgot the conversation: the same words
        // go to a new one.
        this.stopStream();
        id = await this.openNew(sent);
        if (id === null) return true;
        this.settleStream();
        outcome = await this.client.send(id, { text, context, locale, hostOptions });
        if (!current()) return true;
      }
      if (outcome === 'running') {
        this.update({
          ...this.state,
          // Not the last item: the running turn's events may have landed behind it.
          items: this.state.items.filter((item) => item !== asked),
          problem: { code: 'turn-running', detail: null },
        });
        return false;
      }
    } catch (e) {
      if (!current()) return true;
      this.update({
        ...this.state,
        running: false,
        problem: { code: 'failed', detail: e instanceof Error ? e.message : String(e) },
      });
      this.settleStream();
    }
    return true;
  }

  /**
   * Takes up the tab's stored conversation, if the host still holds it, with `asked` after
   * what it held. False when the send that asked is no longer current.
   */
  private async reopen(id: string, sent: number, asked: ConversationItem): Promise<boolean> {
    const view = await this.client.read(id);
    if (this.sends !== sent) return false;
    if (!view) {
      this.ids.set(null);
      return true;
    }
    this.update({ ...this.state, id, items: [...view.items, asked], lastEventId: view.lastEventId });
    for (const call of view.pendingCalls) this.run(call);
    return true;
  }

  /** A cancel the host did not take is a problem to show, never a rejection. */
  async cancel(): Promise<void> {
    const id = this.state.id;
    if (!id || !this.state.running) return;
    const sent = this.sends;
    // Dropped first, so the same failure again is a change the client shows.
    this.dropStopProblem();
    try {
      await this.client.cancel(id);
    } catch (e) {
      // A turn that ended, or a conversation replaced, while the request
      // waited has nothing left to stop.
      if (sent !== this.sends || !this.state.running) return;
      // Still running: the host never took the cancel, so Stop stays.
      this.update({
        ...this.state,
        problem: { code: 'stop-failed', detail: e instanceof Error ? e.message : String(e) },
      });
      return;
    }
    if (sent === this.sends) this.dropStopProblem();
  }

  /** Clears what a Stop that failed said, once it no longer holds. */
  private dropStopProblem(): void {
    if (this.state.problem?.code === 'stop-failed') {
      this.update({ ...this.state, problem: null });
    }
  }

  /** Forgets the conversation here and on the host; the next message opens a new one. */
  async startOver(): Promise<void> {
    const id = this.state.id;
    this.stopStream();
    this.ids.set(null);
    this.calls.clear();
    this.sends++;
    this.update(EMPTY_CONVERSATION);
    if (id) await this.client.forget(id).catch(() => undefined);
  }

  /**
   * Drops the conversation here only: the caller it belonged to is no longer
   * signed in, and nothing showing it is left on screen.
   */
  abandon(): void {
    this.stopStream();
    this.ids.set(null);
    this.calls.clear();
    this.sends++;
    this.abandons++;
    this.visible = false;
    this.update(EMPTY_CONVERSATION);
  }

  /** The new conversation's id, or null when the send that asked for it is no longer current. */
  private async openNew(sent: number): Promise<string | null> {
    const abandoned = this.abandons;
    const id = await this.client.open(this.opening());
    if (this.sends !== sent) {
      // Nobody else holds this id, so left alone it would stay on the host.
      if (this.abandons === abandoned) await this.client.forget(id).catch(() => undefined);
      return null;
    }
    this.ids.set(id);
    this.update({ ...this.state, id, lastEventId: 0 });
    return id;
  }

  private settleStream(): void {
    const id = this.state.id;
    const wanted = id !== null && (this.state.running || this.visible);
    if (wanted && !this.close) {
      this.close = this.client.follow(
        id,
        this.state.lastEventId,
        (e) => this.receive(e),
        () => void this.lost(),
      );
    } else if (!wanted) {
      this.stopStream();
    }
  }

  private stopStream(): void {
    this.close?.();
    this.close = null;
  }

  private receive(event: AssistantEvent): void {
    // A stream reopened after a read replays what that read already holds.
    if (event.id <= this.state.lastEventId) return;
    const items = [...this.state.items];
    let running = this.state.running;
    switch (event.name) {
      case 'text': {
        const last = items.at(-1);
        if (last?.kind === 'reply') {
          items[items.length - 1] = { kind: 'reply', text: last.text + event.data.delta };
        } else {
          items.push({ kind: 'reply', text: event.data.delta });
        }
        break;
      }
      case 'tool_started':
        items.push({ kind: 'tool', ...event.data, ok: null });
        break;
      case 'tool_finished': {
        const at = items.findIndex((i) => i.kind === 'tool' && i.callId === event.data.callId);
        const tool = items[at];
        if (tool?.kind === 'tool') items[at] = { ...tool, ...event.data };
        break;
      }
      case 'client_tool_call':
        this.run(event.data);
        break;
      case 'turn_ended':
        items.push({ kind: 'end', reason: event.data.reason, category: event.data.category });
        running = false;
        // The host was heard from and the turn is over: a Stop that failed no
        // longer matters.
        this.dropStopProblem();
        break;
      case 'error':
        this.update({
          ...this.state,
          problem: { code: 'provider', detail: event.data.detail ?? event.data.title },
        });
        break;
    }
    this.update({ ...this.state, items, running, lastEventId: event.id });
    if (event.name === 'turn_ended') void this.settle();
  }

  private run(call: AssistantEvents['client_tool_call']): void {
    const id = this.state.id;
    const known = this.calls.get(call.callId);
    if (!id || known === 'running' || known === 'answered') return;
    this.calls.set(call.callId, 'running');
    const sent = this.sends;
    // One at a time, in the order they came: a round that opens a page and
    // then acts on it must not start the second before the first has landed.
    this.running = this.running.then(async () => {
      // A call that waited behind a slow one runs only if its turn is still the
      // conversation's running turn: after a cancel, a start over, or a new message
      // since, it would navigate for a turn nobody is waiting on. Forgotten and not
      // marked, because a turn lost sight of may still be waiting for it; what it already
      // came to is kept, so that a later read sends it and does not run it again.
      if (this.state.id !== id || !this.state.running || this.sends !== sent) {
        if (known === undefined) this.calls.delete(call.callId);
        else this.calls.set(call.callId, known);
        return;
      }
      const outcome = known ?? (await this.tools.run(call.name, call.input));
      try {
        await this.client.answer(id, { callId: call.callId, ...outcome });
        this.calls.set(call.callId, 'answered');
      } catch {
        this.calls.set(call.callId, outcome);
      }
    });
  }

  /** Once a turn ends, a read settles what the stream missed; then an unwanted stream closes. */
  private async settle(): Promise<void> {
    const id = this.state.id;
    const sent = this.sends;
    const view = id ? await this.client.read(id).catch(() => null) : null;
    if (view && sent === this.sends && view.id === this.state.id && view.lastEventId >= this.state.lastEventId) {
      this.update({
        ...this.state,
        items: view.items,
        running: view.running,
        lastEventId: view.lastEventId,
      });
    }
    this.settleStream();
  }

  private async lost(): Promise<void> {
    this.stopStream();
    const id = this.state.id;
    const sent = this.sends;
    // A sheet closed and reopened while this read waits starts another: only
    // the latest may write its answer back, or a late failure would stand
    // over a stream the newer read has already reopened.
    const read = ++this.reads;
    const latest = () => sent === this.sends && id === this.state.id && read === this.reads;
    // Only a 404 says the host has forgotten it, and read() answers that with
    // null; a read that throws (a 5xx, no network, a token being renewed) says
    // nothing of the kind, so the id is kept and the problem is a retryable one.
    let view: ConversationView | null;
    try {
      view = id ? await this.client.read(id) : null;
    } catch (e) {
      if (!latest()) return;
      this.update({
        ...this.state,
        running: false,
        problem: { code: 'unreachable', detail: e instanceof Error ? e.message : String(e) },
      });
      return;
    }
    // A send, a new conversation, a start-over or a newer read since this one
    // began makes its answer someone else's.
    if (!latest()) return;
    if (view) {
      this.update({
        ...this.state,
        items: view.items,
        running: view.running,
        lastEventId: view.lastEventId,
        // The host answered, so it can be reached again.
        problem: this.state.problem?.code === 'unreachable' ? null : this.state.problem,
      });
      // A turn the read finds over has no Stop left to try again.
      if (!view.running) this.dropStopProblem();
      this.settleStream();
      for (const call of view.pendingCalls) this.run(call);
      return;
    }
    this.ids.set(null);
    this.update({
      ...this.state,
      id: null,
      running: false,
      lastEventId: 0,
      problem: { code: 'gone', detail: null },
    });
  }

  private update(state: ConversationState): void {
    this.state = state;
    this.onChange(state);
  }
}
