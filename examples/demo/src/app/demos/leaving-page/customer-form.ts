import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { MutationScope, provideMutationScope } from '@ngsignal/mutation';
import { httpMutation } from '@ngsignal/mutation/http';

/** Shown as code on the Leaving a page use case, not rendered there. */
@Component({
  selector: 'app-customer-form',
  templateUrl: './customer-form.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  // #region code
  // This component's own scope: it counts its writes only, not the page's.
  providers: [provideMutationScope()],
  // #endregion
})
export class CustomerForm {
  // #region code
  protected readonly scope = inject(MutationScope);

  protected readonly saveName = httpMutation<string, void>(
    (name) => ({ method: 'PATCH', url: '/api/customers/1', body: { name } }),
    { concurrency: 'queue-latest' },
  );

  /** For whatever closes this form (a tab, a drawer): its writes, whatever the rest of the page does. */
  canClose(): boolean {
    return !(this.scope.isPending() || this.scope.hasError());
  }
  // #endregion
}
