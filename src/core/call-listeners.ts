import type { Signal } from '@angular/core';

/** A call of a mutation: the same object from the time it leaves to the time it settles, whatever its input. */
export interface CallRef {
  readonly input: unknown;
  /** Its rank among the calls of its mutation, in the order they started. */
  readonly order: number;
}

/** A call that settled: successful with its output, or failed. */
export type SettledCall =
  | {
      readonly call: CallRef;
      readonly ok: true;
      readonly output: unknown;
    }
  | { readonly call: CallRef; readonly ok: false };

/** What a view hears of the calls of a mutation. A call aborted by `reset()` or destroy never settles. */
export interface CallListener {
  /** The call leaves: its `mutationFn` runs, after its turn in a queue and its debounce. */
  sent(call: CallRef): void;
  /** The call's response landed, before a queue lets the next call leave. */
  landed(call: CallRef): void;
  /** The call settled, before its callbacks. */
  settled(settled: SettledCall): void;
  /** The call was aborted by `reset()` or destroy after it left: the server may have applied it. */
  aborted(call: CallRef): void;
}

// Created on first use: `sideEffects: false` forbids module-level allocations.
let listenersById: WeakMap<object, Set<CallListener>> | undefined;
let pendingCallsById: WeakMap<object, () => readonly CallRef[]> | undefined;

/** Called by `createMutation()`: how a view reads the calls behind its `pendingInputs` signal, `id`. */
export function exposePendingCalls(id: object, read: () => readonly CallRef[]): void {
  pendingCallsById ??= new WeakMap();
  pendingCallsById.set(id, read);
}

/**
 * The calls behind a `pendingInputs` signal, in its order and tracked like it: two calls with the
 * same input are two calls. A `MutationRef` implemented by hand gets a new call per read.
 */
export function pendingCallsOf(pendingInputs: Signal<readonly unknown[]>): readonly CallRef[] {
  const inputs = pendingInputs();
  return pendingCallsById?.get(pendingInputs)?.() ?? inputs.map((input, order) => ({ input, order }));
}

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
export function notifyMutationSent(id: object, call: CallRef): void {
  notify(id, (listener) => listener.sent(call));
}

/** Called by `createMutation()` when a call's `mutationFn` resolves or rejects. */
export function notifyMutationLanded(id: object, call: CallRef): void {
  notify(id, (listener) => listener.landed(call));
}

/** Called by `createMutation()` for each call that settles without being aborted. */
export function notifyMutationSettled(id: object, settled: SettledCall): void {
  notify(id, (listener) => listener.settled(settled));
}

/** Called by `createMutation()` for each call aborted after its `mutationFn` ran. */
export function notifyMutationAborted(id: object, call: CallRef): void {
  notify(id, (listener) => listener.aborted(call));
}

function notify(id: object, tell: (listener: CallListener) => void): void {
  const listeners = listenersById?.get(id);
  if (listeners) {
    // A copy: a listener registered by another one waits for the next call.
    const errors: unknown[] = [];
    for (const listener of Array.from(listeners)) {
      try {
        tell(listener);
      } catch (error) {
        errors.push(error);
      }
    }
    // Report through the mutation's ErrorHandler after every view has heard the event.
    if (errors.length > 1) throw new AggregateError(errors, 'Multiple mutation listeners failed');
    if (errors.length === 1) throw errors[0];
  }
}
