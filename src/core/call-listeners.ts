import type { Signal } from '@angular/core';

/** A call of a mutation: the same object from the time it leaves to the time it settles, whatever its input. */
export interface CallRef {
  readonly input: unknown;
  /** Its rank among the calls of its mutation, in the order they started. */
  readonly order: number;
  /** When it left, on `callClock`: unset while it waits its turn, and for a ref implemented by hand. */
  readonly sentAt?: number | undefined;
  /** When its response landed, on `callClock`, before a queue lets the next call leave. */
  readonly landedAt?: number | undefined;
}

// A logical clock, one for every mutation: it tells which of two events came first, not how long ago.
// A timer wouldn't do: two events of the same task could get the same time.
let clock = 0;

export const callClock = {
  now: () => clock,
  tick: () => ++clock,
};

/** How a call settled, unless it was aborted. */
export type Outcome<TOutput, TError> =
  | { readonly ok: true; readonly output: TOutput; readonly error?: undefined }
  | { readonly ok: false; readonly error: TError; readonly output?: undefined };

export type SettledCall = { readonly call: CallRef } & Outcome<unknown, unknown>;

/** What a view hears of the calls of a mutation. A call aborted by `reset()` or destroy never settles. */
export interface CallListener {
  /** The call leaves: its `mutationFn` runs, after its turn in a queue and its debounce. */
  sent(call: CallRef): void;
  /** The call settled, before its callbacks. */
  settled(settled: SettledCall): void;
  /** The call was aborted by `reset()` or destroy after it left: the server may have applied it. */
  aborted(call: CallRef): void;
}

/** The calls of one mutation, for its views. */
interface CallChannel {
  readonly listeners: Set<CallListener>;
  readonly pendingCalls: () => readonly CallRef[];
}

// Created on first use: `sideEffects: false` forbids module-level allocations.
let channelsById: WeakMap<object, CallChannel> | undefined;

/**
 * Opens the channel of a mutation, identified by its `pendingInputs` signal: an adapter spreads the
 * ref into a new object, the signal stays the same. What it returns tells every listener.
 */
export function openCallChannel(id: object, pendingCalls: () => readonly CallRef[]): CallListener {
  const listeners = new Set<CallListener>();
  channelsById ??= new WeakMap();
  channelsById.set(id, { listeners, pendingCalls });
  return {
    sent: (call) => tellAll(listeners, (listener) => listener.sent(call)),
    settled: (settled) => tellAll(listeners, (listener) => listener.settled(settled)),
    aborted: (call) => tellAll(listeners, (listener) => listener.aborted(call)),
  };
}

/**
 * The calls behind a `pendingInputs` signal, in its order and tracked like it: two calls with the
 * same input are two calls. A `MutationRef` implemented by hand gets a new call per read.
 */
export function pendingCallsOf(pendingInputs: Signal<readonly unknown[]>): readonly CallRef[] {
  const inputs = pendingInputs();
  return channelsById?.get(pendingInputs)?.pendingCalls() ?? inputs.map((input, order) => ({ input, order }));
}

/** Listens to a mutation, unless it was implemented by hand. Returns the function that stops it. */
export function onMutationCalls(id: object, listener: CallListener): () => void {
  const listeners = channelsById?.get(id)?.listeners;
  listeners?.add(listener);
  return () => {
    listeners?.delete(listener);
  };
}

function tellAll(listeners: ReadonlySet<CallListener>, tell: (listener: CallListener) => void): void {
  const errors: unknown[] = [];
  // A copy: a listener registered by another one waits for the next call.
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
