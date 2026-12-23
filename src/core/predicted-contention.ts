import { untracked } from '@angular/core';
import { pendingCallsOf, type CallRef, type SettledCall } from './call-listeners.js';
import { isEntity, keyOfInput, type Change, type KeyedChanges } from './predicted-changes.js';

/** When a call the view saw was in flight: from the time it left to the time its response landed. */
interface Flight {
  readonly call: CallRef;
  readonly change: Change;
  readonly keys: readonly unknown[];
  readonly sentAt: number;
  readonly landedAt?: number;
}

type LandedFlight = Flight & { readonly landedAt: number };

/**
 * Tells whether a settled call overlapped, in flight, a call on the same entity: their responses
 * may land in another order than the server applied them. Creations also share the end of the list.
 */
export function trackContention({ changes, key }: KeyedChanges) {
  const listEnd = {};
  const pendingCalls = (change: Change) => untracked(() => pendingCallsOf(change.pendingInputs));
  const touched = (change: Change, items: readonly unknown[]): unknown[] => [
    ...items.map((item) => keyOfInput(item, key)).filter((itemKey) => itemKey !== undefined),
    ...(change.appends ? [listEnd] : []),
  ];
  let clock = 0;
  // The calls already pending when it was created count as in flight
  // since ever: it missed their start.
  let flights: Flight[] = changes.flatMap((change) =>
    pendingCalls(change).map((call) => ({ call, change, keys: touched(change, [call.input]), sentAt: -1 })),
  );
  const overlaps = (own: LandedFlight, other: Flight) => other.sentAt < own.landedAt && (other.landedAt ?? Infinity) > own.sentAt;
  const replace = (flight: Flight, next: Flight) => {
    flights = flights.map((other) => (other === flight ? next : other));
  };
  const pendingSet = () => new Set(changes.flatMap(pendingCalls));
  const contends = (own: LandedFlight) =>
    flights.some((other) => other !== own && overlaps(own, other) && other.keys.some((otherKey) => own.keys.includes(otherKey)));
  // A settled flight matters only while another call that could overlap it is pending.
  const prune = (pending: ReadonlySet<CallRef>) => {
    let earliest = Infinity;
    for (const flight of flights) {
      if (pending.has(flight.call)) earliest = Math.min(earliest, flight.sentAt);
    }
    flights = flights.filter(({ call, landedAt }) => pending.has(call) || (landedAt !== undefined && landedAt > earliest));
  };

  return {
    aborted: () => prune(pendingSet()),
    sent(change: Change, call: CallRef): void {
      // In place of the flight "since ever" of a call that waited its turn when the view was created.
      flights = [...flights.filter((other) => other.call !== call), { call, change, keys: touched(change, [call.input]), sentAt: ++clock }];
    },
    landed(call: CallRef): void {
      // None for a call aborted in flight and forgotten since: it only lands later.
      const flight = flights.find((other) => other.call === call);
      if (flight) {
        replace(flight, { ...flight, landedAt: ++clock });
      }
    },
    /**
     * Records a settled call, and returns whether it contended. One that never landed, its
     * `mutationFn` having thrown at once, counts as contended: it can't be placed in time.
     */
    settle(change: Change, settled: SettledCall, awaiting: readonly Pick<Flight, 'change' | 'call'>[]): boolean {
      const landed = flights.find((other): other is LandedFlight => other.call === settled.call && other.landedAt !== undefined);
      let own: LandedFlight | undefined;
      if (landed) {
        // Its output may touch one more entity, e.g. a creation's key given by the server. An output
        // that is no entity is no key either: two deletes answered alike don't share a row.
        const { input } = settled.call;
        own = { ...landed, keys: touched(change, settled.ok && isEntity(settled.output) ? [input, settled.output] : [input]) };
        replace(landed, own);
      }
      const pending = pendingSet();
      // An aborted request may have left pendingInputs before its abort notification.
      flights = flights.filter((other) => other.landedAt !== undefined || pending.has(other.call));
      const conflicts = (flight: Flight) => awaiting.some((previous) =>
        touched(previous.change, [previous.call.input]).some((itemKey) => flight.keys.includes(itemKey)),
      );
      const isContended = own === undefined || contends(own) || conflicts(own);
      prune(pending);
      return isContended;
    },
  };
}
