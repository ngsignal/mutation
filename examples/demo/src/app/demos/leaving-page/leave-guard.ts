import { inject } from '@angular/core';
import type { CanDeactivateFn, Route } from '@angular/router';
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

/** The page's "On leave" field picks the guard: a demo setting, not something to copy. */
const leavePage: CanDeactivateFn<LeavingPage> = (page) =>
  page.onLeave() === 'wait' ? waitForSaves() : askBeforeLeaving();

/** The route's scope and guard, spread into its entry in `app.routes.ts`. */
export const leavingPageRoute = {
  // #region code
  // Every mutation created under this route reports to the scope, nested scopes included.
  providers: [provideMutationScope({ beforeUnload: true })],
  // #endregion
  canDeactivate: [leavePage],
} satisfies Pick<Route, 'providers' | 'canDeactivate'>;
