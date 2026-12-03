import { inject } from '@angular/core';
import type { Route } from '@angular/router';
import { MutationScope, provideMutationScope } from '@ngsignal/mutation';
import type { LeavingPage } from './leaving-page';

// #region code
/** Asks while a save is pending or the last one failed. */
function askBeforeLeaving(): boolean {
  const scope = inject(MutationScope);
  return !(scope.isPending() || scope.hasError()) || confirm('Your edits are not saved. Leave anyway?');
}

/** Waits for the saves in flight, then asks only if one failed. */
async function waitForSaves(): Promise<boolean> {
  const scope = inject(MutationScope);
  await scope.whenSettled();
  return !scope.hasError() || confirm('Your last edit failed to save. Leave anyway?');
}
// #endregion

/** The route's scope and guard, spread into its entry in `app.routes.ts`. */
export const leavingPageRoute = {
  // #region code
  // Every mutation created under this route reports to the scope, nested scopes included.
  providers: [provideMutationScope({ beforeUnload: true })],
  // In an app, pick one: `canDeactivate: [askBeforeLeaving]`. Here the "On leave" field picks.
  canDeactivate: [
    (page: LeavingPage) => (page.onLeave() === 'wait' ? waitForSaves() : askBeforeLeaving()),
  ],
  // #endregion
} satisfies Pick<Route, 'providers' | 'canDeactivate'>;
