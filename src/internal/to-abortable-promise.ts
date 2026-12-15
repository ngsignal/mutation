import { Subscriber, type Observable } from 'rxjs';

/**
 * `lastValueFrom()` that unsubscribes when `abortSignal` aborts. Written by hand because
 * `lastValueFrom()` is RxJS 7+.
 */
export function toAbortablePromise<T>(source: Observable<T>, abortSignal: AbortSignal, emptyMessage: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (abortSignal.aborted) {
      reject(abortSignal.reason);
      return;
    }

    let last: { value: T } | undefined;

    const settle = (applyOutcome: () => void) => {
      abortSignal.removeEventListener('abort', onAbort);
      applyOutcome();
    };

    const subscriber = new Subscriber<T>({
      next: (value) => {
        last = { value };
      },
      error: (error: unknown) => settle(() => reject(error)),
      complete: () => settle(() => (last ? resolve(last.value) : reject(new Error(emptyMessage)))),
    });
    // Close even synchronous producers before subscribe() returns.
    const onAbort = () => {
      settle(() => reject(abortSignal.reason));
      subscriber.unsubscribe();
    };
    abortSignal.addEventListener('abort', onAbort);
    source.subscribe(subscriber);
  });
}
