import * as mainEntry from './index';

// The main entry must not load the Observable/HttpClient variants: they import `rxjs` and
// `@angular/common/http`, both optional peers.
vi.mock('./rxjs-interop/rx-mutation.js', () => {
  throw new Error('the main entry must not import rx-mutation');
});
vi.mock('./http/http-mutation.js', () => {
  throw new Error('the main entry must not import http-mutation');
});

describe('main entry point', () => {
  it('only exposes mutation(), mutationQueue(), wasNeverSent(), the mutation scope and the predicted resource', () => {
    expect(Object.keys(mainEntry).sort()).toEqual([
      'MutationScope',
      'insert',
      'mutation',
      'mutationQueue',
      'predictedResource',
      'provideMutationScope',
      'remove',
      'update',
      'wasNeverSent',
    ]);
  });
});
