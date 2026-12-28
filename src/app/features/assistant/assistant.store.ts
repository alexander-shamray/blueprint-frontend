import { Injectable, LOCALE_ID, computed, effect, inject, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { Preferences } from '@capacitor/preferences';
import { PERMISSIONS } from '@core/api/types';
import {
  AssistantConversation,
  ConversationState,
  EMPTY_CONVERSATION,
  IdStore,
} from '@core/assistant/assistant-client';
import { AssistantTransport } from '@core/assistant/assistant-transport';
import { ClientToolRegistry } from '@core/assistant/client-tools';
import { AssistantStatus, OpenConversation } from '@core/assistant/protocol';
import { AuthService } from '@core/auth/auth.service';
import { RateLimitWindows } from '@core/errors/rate-limit';
import { pathOf } from '@core/log/client-log';
import { shopCatalogue } from './shop-catalogue';
import { shopTools } from './shop-tools';

/**
 * Where the tab keeps its conversation's id (AI assistant design §5.5): for
 * the tab, so a reload redraws the conversation and a new tab starts its own.
 * It is kept with the subject it belongs to, and read back only for that one.
 */
export const CONVERSATION_KEY = 'blueprint.assistant.conversation';

/**
 * Holds the provider `subject` was told about, so a different one asks again
 * (AI assistant design §10). Per customer and not per device, so a second
 * customer on a shared device is told too (client-architecture.md §19).
 */
export function noticeKey(subject: string): string {
  return `assistant-notice:${subject}`;
}

/** The waits before each re-read of a status read that could not say (the last is the final try). */
export const STATUS_RETRY_MS: readonly number[] = [2_000, 10_000, 30_000];

/** What the shop says it is when it opens a conversation. */
export const CLIENT = { name: 'blueprint-frontend', version: '1' } as const;

/**
 * The tab's id for `subject`. Another customer's is never offered: the BFF keys
 * every read by the caller and would answer 404. A storage that refuses (a
 * private window, blocked site data) keeps no id, and nothing fails.
 */
function tabIds(subject: () => string | null): IdStore {
  return {
    get: () => {
      const own = subject();
      try {
        const stored = JSON.parse(sessionStorage.getItem(CONVERSATION_KEY) ?? 'null') as {
          subject?: unknown;
          id?: unknown;
        } | null;
        return own !== null && stored?.subject === own && typeof stored.id === 'string' ? stored.id : null;
      } catch {
        return null;
      }
    },
    set: (id) => {
      const own = subject();
      try {
        if (id === null || own === null) sessionStorage.removeItem(CONVERSATION_KEY);
        else sessionStorage.setItem(CONVERSATION_KEY, JSON.stringify({ subject: own, id }));
      } catch {
        // Without storage a reload starts a new conversation, which is all it costs.
      }
    },
  };
}

/**
 * The customer's assistant and its one conversation. The status is read at
 * sign-in, because the BFF's whole `/v1/assistant` group requires a principal,
 * and nothing renders until it says `enabled` (client-architecture.md §19).
 */
@Injectable({ providedIn: 'root' })
export class AssistantStore {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly rateLimit = inject(RateLimitWindows).authenticated;
  private readonly locale = inject(LOCALE_ID);
  private readonly client = inject(AssistantTransport).client();
  private readonly tools = new ClientToolRegistry();

  private readonly status = signal<AssistantStatus | null>(null);
  private readonly conversationState = signal<ConversationState>(EMPTY_CONVERSATION);
  /** The provider the current customer acknowledged, or null; reset with every subject. */
  private readonly acknowledged = signal<string | null>(null);
  private readonly navigations = signal(0);
  /** The subject last seen; `undefined` until the first read. */
  private lastSubject: string | null | undefined = undefined;
  /**
   * Bumped by every change of subject, so a status loop belongs to the session
   * that began it: a sign-out and a sign-in as the same subject is another
   * session, and the first's loop must not race the second's.
   */
  private session = 0;

  private readonly subject = computed(() => this.auth.user()()?.subject ?? null);
  private readonly conversation = new AssistantConversation(
    this.client,
    this.tools,
    () => this.opening(),
    tabIds(() => this.lastSubject ?? null),
    (state) => this.conversationState.set(state),
  );

  /** Whether the assistant's entry point and panel render at all. */
  readonly available = computed(() => this.status()?.enabled === true);
  /** The provider the conversation goes to, named in the panel (design §10). */
  readonly provider = computed(() => this.status()?.provider ?? null);
  /** Whether the first message still waits on the data notice being acknowledged. */
  readonly noticePending = computed(() => this.acknowledged() !== this.provider());
  readonly state = this.conversationState.asReadonly();
  /** Bumped each time a UI tool changed the page, so the panel can step aside to show it. */
  readonly navigated = this.navigations.asReadonly();

  constructor() {
    for (const tool of shopTools({
      navigate: (commands) => this.navigate(commands),
      canPublish: () => this.canPublish(),
    })) {
      this.tools.register(tool);
    }

    effect(() => {
      const subject = this.subject();
      untracked(() => this.signedIn(subject));
    });
  }

  setVisible(visible: boolean): void {
    this.conversation.setVisible(visible);
  }

  async acknowledgeNotice(): Promise<void> {
    const provider = this.provider();
    const subject = this.lastSubject;
    if (provider === null || subject === undefined || subject === null) return;
    this.acknowledged.set(provider);
    try {
      await Preferences.set({ key: noticeKey(subject), value: provider });
    } catch {
      // Unrecorded, the notice is shown again next time, which is the safe side.
    }
  }

  /**
   * The route the customer is on goes as the turn's context (AI assistant design
   * §5.1), as its path alone: a query, a fragment or a `;key=value` that a link
   * supplied would otherwise go on to the provider. False when the text was not taken.
   */
  async send(text: string): Promise<boolean> {
    if (!this.available() || this.noticePending()) return false;
    const route = pathOf(this.router.url).replace(/;[^/]*/g, '');
    return this.conversation.send(text, { route }, this.locale);
  }

  cancel(): Promise<void> {
    return this.conversation.cancel();
  }

  startOver(): Promise<void> {
    return this.conversation.startOver();
  }

  /**
   * The first subject seen drops nothing: a reload should redraw the tab's
   * conversation. A change away from a customer abandons theirs without asking
   * the host, which does not admit the next caller to it.
   */
  private signedIn(subject: string | null): void {
    if (subject === this.lastSubject) return;
    const previous = this.lastSubject;
    this.lastSubject = subject;
    const session = ++this.session;
    this.status.set(null);
    this.acknowledged.set(null);
    if (previous !== undefined && previous !== null) this.conversation.abandon();
    if (subject !== null) {
      void this.readNotice(subject, session);
      void this.load(subject, session);
    }
  }

  private async load(subject: string, session: number): Promise<void> {
    const current = () => this.session === session && this.subject() === subject;
    let status = await this.read(current);
    // `null` is a read that could not say, not an answer: it is read again
    // rather than hiding the assistant until the next sign-in.
    for (const wait of STATUS_RETRY_MS) {
      if (status !== null || !current()) break;
      await new Promise((resolve) => setTimeout(resolve, wait));
      if (!current()) return;
      status = await this.read(current);
    }
    // A sign-out, or another session, since the read began makes it stale.
    if (!current()) return;
    this.status.set(status);
    if (status?.enabled) await this.conversation.resume();
  }

  /**
   * Waits out a 429 window of the authenticated limiter first: a read sent
   * inside it is one the client expects to be refused, which restarts the
   * window. Sends nothing once the session is over.
   */
  private async read(current: () => boolean): Promise<AssistantStatus | null> {
    while (current() && this.rateLimit.blocked()) {
      await new Promise((resolve) => setTimeout(resolve, this.rateLimit.remaining() * 1000));
    }
    return current() ? this.client.status() : null;
  }

  /** What `subject` acknowledged, unless another session has begun since the read. */
  private async readNotice(subject: string, session: number): Promise<void> {
    try {
      const { value } = await Preferences.get({ key: noticeKey(subject) });
      if (value !== null && this.session === session && this.acknowledged() === null) {
        this.acknowledged.set(value);
      }
    } catch {
      // Unread, the notice is shown, which is the safe side.
    }
  }

  private opening(): OpenConversation {
    return {
      client: CLIENT,
      locale: this.locale,
      catalogue: shopCatalogue(this.canPublish()),
      clientTools: this.tools.descriptors(),
      hostOptions: null,
    };
  }

  private canPublish(): boolean {
    return this.auth.hasPermission(PERMISSIONS.catalogWrite);
  }

  private async navigate(commands: readonly string[]): Promise<boolean> {
    const target = this.router.createUrlTree([...commands]);
    // The router ignores a navigation to where it already is and answers false, which
    // the model would be told is a page that could not be opened.
    const there = this.router.serializeUrl(target) === this.router.url;
    const done = there || (await this.router.navigateByUrl(target));
    if (done) this.navigations.update((n) => n + 1);
    return done;
  }
}
