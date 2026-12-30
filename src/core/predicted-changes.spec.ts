import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import fc from 'fast-check';
import { ada, bob, controlledMutation, fakeSource, resolved, settled, view, type FakeSource, type User } from '../testing/predicted';
import { mutation } from './mutation';
import { predictedResource } from './predicted';
import { insert, remove, update } from './predicted-changes';
import type { PredictedMutation } from './predicted.types';

beforeEach(() => {
  TestBed.configureTestingModule({
    providers: [provideZonelessChangeDetection()],
  });
});

describe('insert()', () => {
  it('shows a pending input at the end of the list, and drops it when the call fails', async () => {
    const { source } = fakeSource(resolved([ada]));
    const create = controlledMutation<User>();
    const users = view(source, [insert(create.ref)]);

    void create.ref.mutate(bob);
    expect(users.value()).toEqual([ada, bob]);

    await create.fail();
    expect(users.value()).toEqual([ada]);
  });

  it('skips an entity whose key is already in the list: the server version wins', () => {
    const { source } = fakeSource(resolved([ada]));
    const create = controlledMutation<User>();
    const users = view(source, [insert(create.ref)]);

    void create.ref.mutate({ id: 'a', name: 'Ada (draft)' });

    expect(users.value()).toEqual([ada]);
  });

  it('appends an entity without a key', () => {
    interface Draft {
      id?: string;
      name: string;
    }
    const { source } = fakeSource(resolved<Draft[]>([ada]));
    const create = controlledMutation<Draft>();
    const drafts = TestBed.runInInjectionContext(() =>
      predictedResource(source, { key: (draft) => draft.id, mutations: [insert(create.ref)] }),
    );

    void create.ref.mutate({ name: 'Cy' });
    void create.ref.mutate({ name: 'Cy' });

    expect(drafts.value()).toEqual([ada, { name: 'Cy' }, { name: 'Cy' }]);
  });

  it('appends an entity without the key field', () => {
    interface Draft {
      id?: string;
      name: string;
    }
    const { source } = fakeSource(resolved<Draft[]>([ada]));
    const create = controlledMutation<Draft>();
    const drafts = TestBed.runInInjectionContext(() => predictedResource(source, { key: 'id', mutations: [insert(create.ref)] }));

    void create.ref.mutate({ name: 'Cy' });
    void create.ref.mutate({ name: 'Cy' });

    expect(drafts.value()).toEqual([ada, { name: 'Cy' }, { name: 'Cy' }]);
  });

});

describe('update()', () => {
  it('merges the input into the entity with the same key, and drops it when the call fails', async () => {
    const { source } = fakeSource(resolved([ada, bob]));
    const rename = controlledMutation<Pick<User, 'id' | 'name'>>();
    const users = view(source, [update(rename.ref)]);

    void rename.ref.mutate({ id: 'b', name: 'Robert' });
    expect(users.value()).toEqual([ada, { id: 'b', name: 'Robert' }]);

    await rename.fail();
    expect(users.value()).toEqual([ada, bob]);
  });

  it('applies the pending calls in call order: the latest one wins', () => {
    const { source } = fakeSource(resolved([ada]));
    const rename = controlledMutation<User>();
    const users = view(source, [update(rename.ref)]);

    void rename.ref.mutate({ id: 'a', name: 'Ada L.' });
    void rename.ref.mutate({ id: 'a', name: 'Ada Lovelace' });

    expect(users.value()).toEqual([{ id: 'a', name: 'Ada Lovelace' }]);
  });

  it('leaves the list as is when no entity has the key, or the input has none', () => {
    const { source } = fakeSource(resolved([ada]));
    const rename = controlledMutation<Partial<User>>();
    const users = view(source, [update(rename.ref)]);

    void rename.ref.mutate({ id: 'z', name: 'Zoe' });
    void rename.ref.mutate({ name: 'nobody' });

    expect(users.snapshot()).toBe(source.snapshot());
  });

  it('merges the input into the object of an object resource', async () => {
    const { source } = fakeSource(resolved<User>(ada));
    const rename = controlledMutation<Partial<User>>();
    const profile = TestBed.runInInjectionContext(() => predictedResource(source, { key: 'id', mutations: [update(rename.ref)] }));

    void rename.ref.mutate({ id: 'a', name: 'Ada L.' });
    void rename.ref.mutate({ id: 'a', name: 'Ada Lovelace' });
    expect(profile.value()).toEqual({ id: 'a', name: 'Ada Lovelace' });

    await rename.fail();
    await rename.fail();
    expect(profile.value()).toEqual(ada);
  });

  it('leaves the object as is when the input is for another one, or has no key', () => {
    const { source } = fakeSource(resolved<User>(ada));
    const rename = controlledMutation<Partial<User>>();
    const profile = TestBed.runInInjectionContext(() => predictedResource(source, { key: 'id', mutations: [update(rename.ref)] }));

    void rename.ref.mutate({ id: 'b', name: 'Robert' });
    void rename.ref.mutate({ name: 'Nobody' });

    expect(profile.value()).toBe(ada);
  });

  it('merges every input into an object without an id, given a constant key', async () => {
    const { source, reload } = fakeSource(resolved({ theme: 'light', locale: 'fr' }));
    const save = controlledMutation<{ theme?: string; locale?: string }>();
    const settings = TestBed.runInInjectionContext(() =>
      predictedResource(source, { key: () => 'settings', mutations: [update(save.ref)] }),
    );

    void save.ref.mutate({ theme: 'dark' });
    expect(settings.value()).toEqual({ theme: 'dark', locale: 'fr' });
    await settled(save.succeed());

    expect(source.value()).toEqual({ theme: 'dark', locale: 'fr' });
    expect(reload).not.toHaveBeenCalled();
  });
});

describe('remove()', () => {
  it('hides the entity given as input, and shows it again when the call fails', async () => {
    const { source } = fakeSource(resolved([ada, bob]));
    const del = controlledMutation<User>();
    const users = view(source, [remove(del.ref)]);

    void del.ref.mutate(ada);
    expect(users.value()).toEqual([bob]);

    await del.fail();
    expect(users.value()).toEqual([ada, bob]);
  });

  it('hides the entity whose key is the input, and leaves the list as is for an unknown key', () => {
    const { source } = fakeSource(resolved([ada, bob]));
    const del = controlledMutation<string>();
    const users = view(source, [remove(del.ref)]);

    void del.ref.mutate('z');
    expect(users.snapshot()).toBe(source.snapshot());

    void del.ref.mutate('b');
    expect(users.value()).toEqual([ada]);
  });

});

describe("writing the server's response", () => {
  it('writes an insert response into the source, without a reload, and without the old value in between', async () => {
    const { source, reload } = fakeSource(resolved([ada]));
    const create = controlledMutation<User>();
    const users = view(source, [insert(create.ref)]);
    const shown: unknown[] = [];

    void create.ref.mutate({ id: 'tmp', name: 'Bob' });
    shown.push(users.value());
    await settled(create.succeed(bob));
    shown.push(users.value());

    expect(shown).toEqual([
      [ada, { id: 'tmp', name: 'Bob' }],
      [ada, bob],
    ]);
    expect(source.value()).toEqual([ada, bob]);
    expect(reload).not.toHaveBeenCalled();
  });

  it('replaces the entity of the same key when an insert response is already in the source', async () => {
    const { source } = fakeSource(resolved([ada, bob]));
    const create = controlledMutation<User>();
    view(source, [insert(create.ref)]);

    void create.ref.mutate({ id: 'a', name: 'Ada (draft)' });
    await create.succeed({ id: 'a', name: 'Ada (server)' });

    expect(source.value()).toEqual([{ id: 'a', name: 'Ada (server)' }, bob]);
  });

  it('merges an update response into the entity, or into the object of an object resource', async () => {
    const { source } = fakeSource(resolved([ada, bob]));
    const rename = controlledMutation<User>();
    view(source, [update(rename.ref)]);
    const { source: profileSource } = fakeSource(resolved<User>(ada));
    const renameProfile = controlledMutation<Partial<User>>();
    TestBed.runInInjectionContext(() => predictedResource(profileSource, { key: 'id', mutations: [update(renameProfile.ref)] }));

    void rename.ref.mutate({ id: 'b', name: 'Robert' });
    await rename.succeed({ id: 'b', name: 'Robert (server)' });
    void renameProfile.ref.mutate({ id: 'a', name: 'Ada L.' });
    await renameProfile.succeed();

    expect(source.value()).toEqual([ada, { id: 'b', name: 'Robert (server)' }]);
    expect(profileSource.value()).toEqual({ id: 'a', name: 'Ada L.' });
  });

  it('removes the entity of a successful remove from the source, from its input', async () => {
    const { source } = fakeSource(resolved([ada, bob]));
    const del = controlledMutation<string, void>();
    view(source, [remove(del.ref)]);

    void del.ref.mutate('a');
    await del.succeed();

    expect(source.value()).toEqual([bob]);
  });

  it('reloads for an update response that reaches no entity, e.g. without its key, and shows the call until then', async () => {
    const { source, snapshot, reload, update: write } = fakeSource(resolved([ada]));
    const rename = controlledMutation<User, Partial<User>>();
    const users = view(source, [update(rename.ref)]);

    void rename.ref.mutate({ id: 'a', name: 'Ada L.' });
    await settled(rename.succeed({ name: 'Ada L.' }));

    expect(write).not.toHaveBeenCalled();
    expect(reload).toHaveBeenCalledOnce();
    expect(users.value()).toEqual([{ id: 'a', name: 'Ada L.' }]);

    snapshot.set(resolved([{ id: 'a', name: 'Ada L. (server)' }]));
    expect(users.value()).toEqual([{ id: 'a', name: 'Ada L. (server)' }]);
  });

  it('reloads for an insert response without its key, and shows the input until then', async () => {
    const { source, reload, update: write } = fakeSource(resolved([ada]));
    const create = controlledMutation<User>();
    const users = view(source, [insert(create.ref)]);

    void create.ref.mutate(bob);
    await settled(create.succeedWith({ name: 'Bob' } as User));

    expect(write).not.toHaveBeenCalled();
    expect(reload).toHaveBeenCalledOnce();
    expect(users.value()).toEqual([ada, bob]);
  });

  it('reloads for a response that is no entity, e.g. an empty body typed as one, on a list or an object', async () => {
    const { source, reload, update: write } = fakeSource(resolved([ada]));
    const { source: profileSource, reload: reloadProfile, update: writeProfile } = fakeSource(resolved<User>(ada));
    const { create, rename } = TestBed.runInInjectionContext(() => ({
      create: mutation((_user: User) => Promise.resolve(null as unknown as User)),
      rename: mutation((_changes: Partial<User>) => Promise.resolve(null as unknown as Partial<User>)),
    }));
    const users = view(source, [insert(create)]);
    TestBed.runInInjectionContext(() => predictedResource(profileSource, { key: 'id', mutations: [update(rename)] }));

    await create.mutate(bob);
    await rename.mutate({ id: 'a', name: 'Ada L.' });
    TestBed.tick();

    expect(create.isSuccess()).toBe(true);
    expect(users.value()).toEqual([ada, bob]);
    expect([write, writeProfile].some((each) => each.mock.calls.length > 0)).toBe(false);
    expect(reload).toHaveBeenCalledOnce();
    expect(reloadProfile).toHaveBeenCalledOnce();
  });
});

describe('properties', () => {
  const usersArb = fc
    .uniqueArray(fc.constantFrom('a', 'b', 'c', 'd', 'e'), { maxLength: 5 })
    .map((ids) => ids.map((id) => ({ id, name: `user ${id}` })));
  const idArb = fc.constantFrom('a', 'b', 'c', 'd', 'e', 'z');

  it('returns the very same list when a pending call changes nothing', () => {
    fc.assert(
      fc.property(usersArb, idArb, fc.constantFrom('insert', 'update', 'remove'), (list, id, kind) => {
        fc.pre(kind === 'insert' ? list.some((user) => user.id === id) : !list.some((user) => user.id === id));
        const { source } = fakeSource(resolved(list));
        const m = controlledMutation<User>();
        const change = kind === 'insert' ? insert(m.ref) : kind === 'update' ? update(m.ref) : remove(m.ref);
        const users = view(source, [change]);

        void m.ref.mutate({ id, name: 'changed' });

        expect(users.snapshot()).toBe(source.snapshot());
      }),
    );
  });

  it('changes only the entity of the key, and never duplicates a key', () => {
    fc.assert(
      fc.property(usersArb, idArb, fc.constantFrom('insert', 'update', 'remove'), (list, id, kind) => {
        const { source } = fakeSource(resolved(list));
        const m = controlledMutation<User>();
        const change = kind === 'insert' ? insert(m.ref) : kind === 'update' ? update(m.ref) : remove(m.ref);
        const users = view(source, [change]);

        void m.ref.mutate({ id, name: 'changed' });
        const shown = users.value();

        expect(new Set(shown.map((user) => user.id)).size).toBe(shown.length);
        for (const user of list.filter((other) => other.id !== id)) {
          expect(shown).toContain(user);
        }
        const target = shown.find((user) => user.id === id);
        const expected = kind === 'remove' ? undefined : kind === 'insert' ? (list.find((user) => user.id === id) ?? { id, name: 'changed' }) : list.some((user) => user.id === id) ? { id, name: 'changed' } : undefined;
        expect(target).toEqual(expected);
      }),
    );
  });
});

describe('composite keys', () => {
  interface Membership {
    userId: string;
    teamId: string;
    role: string;
  }
  const adaRed: Membership = { userId: 'a', teamId: 'red', role: 'member' };
  const adaBlue: Membership = { userId: 'a', teamId: 'blue', role: 'member' };
  const bobRed: Membership = { userId: 'b', teamId: 'red', role: 'member' };

  function memberships(source: FakeSource<Membership[]>, mutations: readonly PredictedMutation<readonly Membership[], readonly string[], Partial<Membership>>[]) {
    return TestBed.runInInjectionContext(() => predictedResource(source, { key: ['userId', 'teamId'], mutations }));
  }

  it('reads no key from an input missing one of the fields: it reaches no row', () => {
    const { source } = fakeSource(resolved([adaRed, adaBlue]));
    const promote = controlledMutation<{ userId: string; role: string }, Membership>();
    const rows = memberships(source, [update(promote.ref)]);

    void promote.ref.mutate({ userId: 'a', role: 'owner' });
    TestBed.tick();

    expect(rows.value()).toEqual([adaRed, adaBlue]);
  });

  it.each([
    ['a field', 'id' as const],
    ['one of the fields', ['id', 'name'] as const],
  ])('reads no key from a null value of %s: it reaches no row', (_case, key) => {
    const drafts = [{ id: null, name: 'draft' }, { id: null, name: 'draft' }];
    const { source } = fakeSource<{ id: string | null; name: string }[]>(resolved(drafts));
    const publish = controlledMutation<{ id: string | null; name: string; isPublished?: boolean }>();
    const rows = TestBed.runInInjectionContext(() =>
      predictedResource(source as FakeSource<{ id: string | null; name: string; isPublished?: boolean }[]>, { key, mutations: [update(publish.ref)] }),
    );

    void publish.ref.mutate({ id: null, name: 'draft', isPublished: true });

    expect(rows.value()).toBe(drafts);
  });

  it('reads a key from a function too: the same row as from its fields', () => {
    const { source } = fakeSource(resolved([adaRed, adaBlue]));
    const promote = controlledMutation<Membership>();
    const rows = TestBed.runInInjectionContext(() =>
      predictedResource(source, {
        key: (row) => (row.userId === undefined || row.teamId === undefined ? undefined : [row.userId, row.teamId]),
        mutations: [update(promote.ref)],
      }),
    );

    void promote.ref.mutate({ ...adaBlue, role: 'owner' });
    TestBed.tick();

    expect(rows.value()).toEqual([adaRed, { ...adaBlue, role: 'owner' }]);
  });

  it('compares a tuple key by value: an update, an insert and a remove reach the right row', async () => {
    const { source } = fakeSource(resolved([adaRed, adaBlue, bobRed]));
    const promote = controlledMutation<Membership>();
    const join = controlledMutation<Membership>();
    const leave = controlledMutation<readonly [string, string], void>();
    const rows = memberships(source, [insert(join.ref), update(promote.ref), remove(leave.ref)]);

    void promote.ref.mutate({ userId: 'a', teamId: 'blue', role: 'owner' });
    void join.ref.mutate({ ...bobRed, role: 'guest' });
    void leave.ref.mutate(['a', 'red']);
    TestBed.tick();
    expect(rows.value()).toEqual([
      { userId: 'a', teamId: 'blue', role: 'owner' },
      { userId: 'b', teamId: 'red', role: 'member' },
    ]);

    await settled(promote.succeed());
    await settled(join.succeed());
    await settled(leave.succeed());
    expect(source.value()).toEqual([
      { userId: 'a', teamId: 'blue', role: 'owner' },
      { userId: 'b', teamId: 'red', role: 'guest' },
    ]);
  });

  it('removes by the entity as well as by its tuple key', async () => {
    const { source } = fakeSource(resolved([adaRed, adaBlue]));
    const leave = controlledMutation<Membership, void>();
    const rows = memberships(source, [remove(leave.ref)]);

    void leave.ref.mutate({ ...adaBlue });
    TestBed.tick();

    expect(rows.value()).toEqual([adaRed]);
  });

  it('writes the responses of overlapping calls on different composite entities, and reloads for the same one', async () => {
    const { source, reload, update: write } = fakeSource(resolved([adaRed, adaBlue]));
    const promote = controlledMutation<Membership>();
    memberships(source, [update(promote.ref)]);

    void promote.ref.mutate({ ...adaRed, role: 'owner' });
    void promote.ref.mutate({ ...adaBlue, role: 'owner' });
    await settled(promote.succeed());
    await settled(promote.succeed());
    expect(write).toHaveBeenCalledTimes(2);
    expect(reload).not.toHaveBeenCalled();

    // The same membership, built anew: equal by value, so the calls contend.
    void promote.ref.mutate({ ...adaRed, role: 'member' });
    void promote.ref.mutate({ userId: 'a', teamId: 'red', role: 'guest' });
    await settled(promote.succeed());
    await settled(promote.succeed());
    expect(write).toHaveBeenCalledTimes(2);
    expect(reload).toHaveBeenCalledOnce();
  });

  it('never mistakes a string for the JSON of a tuple', () => {
    interface Row {
      id: string;
      composite: boolean;
    }
    const tuple = { id: 'a', composite: true };
    const lookalike = { id: 'a', composite: false };
    const { source } = fakeSource(resolved<Row[]>([tuple, lookalike]));
    const removeByKey = controlledMutation<string | readonly string[], void>();
    const rows = TestBed.runInInjectionContext(() =>
      predictedResource(source, {
        key: (row): string | string[] => (row.composite ? [row.id!] : JSON.stringify([row.id])),
        mutations: [remove(removeByKey.ref)],
      }),
    );

    void removeByKey.ref.mutate(['a']);
    TestBed.tick();

    expect(rows.value()).toEqual([lookalike]);
  });
});
