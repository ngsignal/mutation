import { inject } from '@angular/core';
import type { Route } from '@angular/router';
import { MutationScope, provideMutationScope } from '@ngsignal/mutation';

/** The autosave route's scope and guard, spread into its entry in `app.routes.ts`. */
export const leaveGuard = {
  // #region code
  // Every mutation created under this route reports to the scope.
  providers: [provideMutationScope({ beforeUnload: true })],
  canDeactivate: [
    () => {
      const scope = inject(MutationScope);
      return (
        !(scope.isPending() || scope.hasError()) ||
        confirm('Your last edits are not saved yet. Leave anyway?')
      );
    },
  ],
  // #endregion
} satisfies Pick<Route, 'providers' | 'canDeactivate'>;
