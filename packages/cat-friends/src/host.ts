/** The parts of the module Host this plugin uses. */
export interface CatFriendsHost {
  readonly dataPath: string;
  readonly config: { get(key: string): Promise<unknown> };
  readonly storage: {
    get(key: string): Promise<{ readonly revision: number; readonly value: unknown } | undefined>;
    list(): Promise<Readonly<Record<string, { readonly revision: number; readonly value: unknown }>>>;
    set(key: string, value: unknown): Promise<unknown>;
    delete(key: string): Promise<unknown>;
  };
  readonly members?: { get(catId: string): Promise<{ readonly nickname?: string; readonly displayName?: string; readonly avatar?: string } | null> };
  readonly threads: {
    get(threadId: string): Promise<{ readonly id: string; readonly createdBy?: string } | null>;
    create(input: { title: string; participants?: readonly string[] }): Promise<{ readonly id: string }>;
  };
  readonly messaging: {
    get(messageId: string): Promise<{
      readonly threadId: string;
      readonly userId: string;
      readonly timestamp: number;
      readonly deliveryStatus?: string;
      readonly from?: { readonly kind: string; readonly userId?: string };
    } | null>;
    send(input: {
      threadId: string;
      idempotencyKey: string;
      identity: string;
      /** Without it the message lies in the conversation and no cat's turn starts. Without `exact` another cat stands in when this one is away. */
      wake?: { catId: string; exact: true };
      sender: { id: string; name: string };
      payload: {
        provenance: { epistemicStatus: 'observation' };
        elements: readonly { elementId: string; kind: 'text'; payload: { text: string } }[];
      };
    }): Promise<{ readonly messageId: string }>;
  };
  log(level: 'debug' | 'info' | 'warn' | 'error', message: string, fields?: Readonly<Record<string, unknown>>): void;
}

/** A request from our own page. The Host lets only the owner make one. */
export interface PageRequest {
  readonly query?: Readonly<Record<string, unknown>>;
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, unknown>>;
}

/** A webhook's action is not handed the request itself: the Host puts it next to the parameters from the manifest. */
export interface PageCall {
  readonly request: PageRequest;
}

/** Host-supplied facts about the calling turn; tool input never contributes to them. */
export interface Caller {
  readonly userId: string;
  readonly threadId: string;
  readonly catId: string;
  readonly originTriggerMessageId?: string;
  readonly ownerAuthProvenance?: string;
  readonly toolExecutionPolicy?: unknown;
  readonly source?: { readonly kind: string };
  assertCurrent(): Promise<void>;
}
