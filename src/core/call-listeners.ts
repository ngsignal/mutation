/**
 * A call that settled: successful with its output and how many calls that started before it are
 * still in flight (the first ones of `pendingInputs()`), or failed.
 */
export type SettledCall =
  | {
      readonly input: unknown;
      readonly ok: true;
      readonly output: unknown;
      readonly olderInFlight: number;
    }
  | { readonly input: unknown; readonly ok: false };

/** What a view hears of the calls of a mutation. A call aborted by `reset()` or destroy never settles. */
export interface CallListener {
  /** The call leaves: its `mutationFn` runs, after its turn in a queue and its debounce. */
  sent(input: unknown): void;
  /** The call's response landed, before a queue lets the next call leave. */
  landed(input: unknown): void;
  /** The call settled, before its callbacks. */
  settled(call: SettledCall): void;
  /** The call was aborted by `reset()` or destroy after it left: the server may have applied it. */
  aborted(input: unknown): void;
}

// Created on first use: `sideEffects: false` forbids module-level allocations.
let listenersById: WeakMap<object, Set<CallListener>> | undefined;

/**
 * Listens to the calls of the mutation identified by `id`, its `pendingInputs` signal: an adapter
 * spreads the ref into a new object, the signal stays the same. Returns the function that stops it.
 */
export function onMutationCalls(id: object, listener: CallListener): () => void {
  listenersById ??= new WeakMap();
  let listeners = listenersById.get(id);
  if (!listeners) {
    listeners = new Set();
    listenersById.set(id, listeners);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Called by `createMutation()` when a call's `mutationFn` runs. */
export function notifyMutationSent(id: object, input: unknown): void {
  notify(id, (listener) => listener.sent(input));
}

/** Called by `createMutation()` when a call's `mutationFn` resolves or rejects. */
export function notifyMutationLanded(id: object, input: unknown): void {
  notify(id, (listener) => listener.landed(input));
}

/** Called by `createMutation()` for each call that settles without being aborted. */
export function notifyMutationSettled(id: object, call: SettledCall): void {
  notify(id, (listener) => listener.settled(call));
}

/** Called by `createMutation()` for each call aborted after its `mutationFn` ran. */
export function notifyMutationAborted(id: object, input: unknown): void {
  notify(id, (listener) => listener.aborted(input));
}

function notify(id: object, tell: (listener: CallListener) => void): void {
  const listeners = listenersById?.get(id);
  if (listeners) {
    // A copy: a listener registered by another one waits for the next call.
    for (const listener of Array.from(listeners)) {
      tell(listener);
    }
  }
}
