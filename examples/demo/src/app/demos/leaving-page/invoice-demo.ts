import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { MutationScope, mutation } from '@ngsignal/mutation';
import { ActivityLog } from '../../shared/activity-log';
import { createFakeInvoiceServer } from '../../shared/fake-api';

@Component({
  selector: 'app-invoice-demo',
  imports: [ActivityLog],
  templateUrl: './invoice-demo.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class InvoiceDemo {
  protected readonly server = createFakeInvoiceServer();

  // #region code
  // The route's scope: this component provides none, its mutation reports to the route's.
  protected readonly scope = inject(MutationScope);

  protected readonly save = mutation(
    (note: string, abortSignal) => this.server.save(note, abortSignal),
    { concurrency: { mode: 'queue-latest', debounce: 500 } },
  );
  // #endregion
}
