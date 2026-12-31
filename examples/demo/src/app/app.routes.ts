import { Routes } from '@angular/router';
import { leavingPageRoute } from './demos/leaving-page/leave-guard';

/**
 * `title` is the page's heading; `data.description` its meta description, shown by search
 * engines and link previews (see `shared/seo-title-strategy.ts`). Keep it under ~155 characters.
 */
export const routes: Routes = [
  {
    path: '',
    loadComponent: () =>
      import('./demos/getting-started-page/getting-started-page').then((m) => m.GettingStartedPage),
    title: 'Getting started',
    data: {
      seoTitle: '@ngsignal/mutation: Signal-based mutations for Angular · Interactive demo',
      description:
        'Interactive demo of @ngsignal/mutation: run POST, PUT, PATCH and DELETE calls in Angular with mutation() and read status, value and error as signals.',
    },
  },
  {
    path: 'manual',
    loadComponent: () =>
      import('./demos/without-mutation-page/without-mutation-page').then(
        (m) => m.WithoutMutationPage,
      ),
    title: 'Without mutation()',
    data: {
      description:
        'The same Angular writes without mutation(): state signals, a generation counter, AbortController, PendingTasks and DestroyRef cleanup written by hand.',
    },
  },
  {
    path: 'concurrent',
    loadComponent: () =>
      import('./demos/concurrent-page/concurrent-page').then((m) => m.ConcurrentPage),
    title: 'Concurrent calls',
    data: {
      description:
        "A second mutate() while a call is in flight: parallel by default, or queued, replaced or dropped with Angular mutation()'s concurrency option.",
    },
  },
  {
    path: 'state',
    loadComponent: () => import('./demos/state-page/state-page').then((m) => m.StatePage),
    title: 'Reading state',
    data: {
      description:
        "Reading an Angular mutation's state as signals: status() and its flags, hasValue(), snapshot() for an exhaustive @switch, input() and a typed error().",
    },
  },
  // The concurrency modes moved to /concurrent (reference) and the use-case pages.
  { path: 'concurrency', redirectTo: 'concurrent' },
  {
    path: 'cancellation',
    loadComponent: () =>
      import('./demos/cancellation-page/cancellation-page').then((m) => m.CancellationPage),
    title: 'Cancellation and reset()',
    data: {
      description:
        'How reset() and destroying the component abort an Angular mutation in flight: the AbortSignal fires, no callback runs and mutate() rejects.',
    },
  },
  // Split into the Refresh a resource() and Optimistic update use cases.
  { path: 'resource', redirectTo: 'optimistic' },
  {
    path: 'form-submit',
    loadComponent: () =>
      import('./demos/form-submit-page/form-submit-page').then((m) => m.FormSubmitPage),
    title: 'Form submit',
    data: {
      description:
        "Saving an Angular form or paying: rxMutation() next to the hand-written Observable version, and concurrency: 'drop' against double submits.",
    },
  },
  {
    path: 'lists',
    loadComponent: () => import('./demos/lists-page/lists-page').then((m) => m.ListsPage),
    title: 'Lists and bulk actions',
    data: {
      description:
        "One Angular mutation shared by every item of a list: pendingInputs() for progress, concurrency: 'queue' to reorder items in order.",
    },
  },
  {
    path: 'autosave',
    loadComponent: () => import('./demos/autosave-page/autosave-page').then((m) => m.AutosavePage),
    title: 'Autosave',
    data: {
      description:
        "Autosaving an Angular document with mutation() and concurrency: 'queue-latest': saves stay in order, overtaken versions skipped, optional debounce.",
    },
  },
  {
    path: 'leaving-a-page',
    loadComponent: () => import('./demos/leaving-page/leaving-page').then((m) => m.LeavingPage),
    title: 'Leaving a page',
    data: {
      description:
        "Angular writes still pending: provideMutationScope() for a route's canDeactivate guard, or for a component's own writes.",
    },
    ...leavingPageRoute,
  },
  {
    path: 'rename-then-delete',
    loadComponent: () =>
      import('./demos/rename-then-delete-page/rename-then-delete-page').then(
        (m) => m.RenameThenDeletePage,
      ),
    title: 'Rename, then delete',
    data: {
      description:
        'Ordering two different Angular mutations on the same data with a shared mutationQueue(): a delete waits for the rename sent before it.',
    },
  },
  {
    path: 'save-per-document',
    loadComponent: () =>
      import('./demos/save-per-document-page/save-per-document-page').then(
        (m) => m.SavePerDocumentPage,
      ),
    title: 'Save per document',
    data: {
      description:
        'Saving several documents in Angular with mutationQueue() and { queue, key }: saves stay in order per document, other documents never wait.',
    },
  },
  {
    path: 'late-writes',
    loadComponent: () =>
      import('./demos/late-writes-page/late-writes-page').then((m) => m.LateWritesPage),
    title: 'Late writes',
    data: {
      description:
        'A save that timed out can land last and overwrite the newer one: refusing it with ETag and If-Match, using Angular httpResource() and httpMutation().',
    },
  },
  {
    path: 'refresh',
    loadComponent: () => import('./demos/refresh-page/refresh-page').then((m) => m.RefreshPage),
    title: 'Refresh a resource()',
    data: {
      description:
        'Keeping an Angular resource() up to date after a write: mutation() reloads it in onSuccess, and the server stays the source of truth.',
    },
  },
  {
    path: 'optimistic',
    loadComponent: () =>
      import('./demos/optimistic-page/optimistic-page').then((m) => m.OptimisticPage),
    title: 'Optimistic update',
    data: {
      description:
        'Showing an Angular write at once: predictedResource() applies the pending mutation() calls over a resource(), with nothing to roll back on failure.',
    },
  },
  {
    path: 'rx',
    loadComponent: () =>
      import('./demos/rx-mutation-page/rx-mutation-page').then((m) => m.RxMutationPage),
    title: 'rxMutation()',
    data: {
      description:
        'rxMutation(), the RxJS counterpart of rxResource() for writes: wrap an Observable such as http.post() and read its state as Angular signals.',
    },
  },
  {
    path: 'http',
    loadComponent: () =>
      import('./demos/http-mutation-page/http-mutation-page').then((m) => m.HttpMutationPage),
    title: 'httpMutation()',
    data: {
      description:
        'httpMutation(), the write counterpart of Angular httpResource(): send POST, PUT and DELETE through HttpClient with statusCode, headers and upload progress.',
    },
  },
  {
    path: 'http-responses',
    loadComponent: () =>
      import('./demos/http-responses-page/http-responses-page').then((m) => m.HttpResponsesPage),
    title: 'httpMutation(): response bodies',
    data: {
      description:
        'Reading response bodies with httpMutation(): validate them with parse, read blobs and text, and track download progress in Angular.',
    },
  },
  {
    path: '**',
    loadComponent: () =>
      import('./demos/not-found-page/not-found-page').then((m) => m.NotFoundPage),
    title: 'Page not found',
    data: { noindex: true },
  },
];
