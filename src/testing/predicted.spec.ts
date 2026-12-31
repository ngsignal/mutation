import { resource, type Resource } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { createDeferred, nextTask } from './mutation';
import { ada, bob, fakeSource, resolved, type User } from './predicted';

type Users = User[] | undefined;

interface LoadingSource {
  readonly source: Resource<Users> & { reload(): boolean; update(updater: (value: Users) => Users): void };
  /** Ends the load in progress. */
  answer(outcome: User[] | Error): Promise<void>;
}

function loadingFake(): LoadingSource {
  const { source, snapshot } = fakeSource<Users>({ status: 'loading', value: undefined });
  return {
    source,
    answer: async (outcome) => snapshot.set(outcome instanceof Error ? { status: 'error', error: outcome } : resolved(outcome)),
  };
}

function loadingResource(): LoadingSource {
  let load = createDeferred<User[]>();
  const loader = () => {
    load = createDeferred<User[]>();
    return load.promise;
  };
  const source = TestBed.runInInjectionContext(() => resource({ loader }));
  TestBed.tick();
  return {
    source,
    answer: (outcome) => {
      TestBed.tick();
      if (outcome instanceof Error) load.reject(outcome);
      else load.resolve(outcome);
      return nextTask();
    },
  };
}

// The specs of predictedResource() rest on the fake: it must not drift from what Angular does.
describe.each([
  ['fakeSource()', loadingFake],
  ["Angular's resource()", loadingResource],
])('%s', (_name, createSource) => {
  it('ignores reload() during its first load', () => {
    const { source } = createSource();

    expect(source.reload()).toBe(false);
    expect(source.snapshot()).toEqual({ status: 'loading', value: undefined });
  });

  it('keeps its value while reloading, and ignores another reload() meanwhile', async () => {
    const { source, answer } = createSource();
    await answer([ada]);

    expect(source.reload()).toBe(true);
    expect(source.snapshot()).toEqual({ status: 'reloading', value: [ada] });
    expect(source.reload()).toBe(false);

    await answer([bob]);
    expect(source.snapshot()).toEqual(resolved([bob]));
  });

  it('reloads from an error, without a value until the answer', async () => {
    const { source, answer } = createSource();
    await answer(new Error('down'));
    expect(source.status()).toBe('error');

    expect(source.reload()).toBe(true);
    expect(source.snapshot()).toEqual({ status: 'reloading', value: undefined });
  });

  it("is 'local' once updated, and reloads from there", async () => {
    const { source, answer } = createSource();
    await answer([ada]);

    source.update((users) => [...users!, bob]);

    expect(source.snapshot()).toEqual({ status: 'local', value: [ada, bob] });
    expect(source.reload()).toBe(true);
  });
});
