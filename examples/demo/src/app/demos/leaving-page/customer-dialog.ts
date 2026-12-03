import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterNextRender,
  inject,
  input,
  output,
  viewChild,
} from '@angular/core';
import { MutationScope, mutation, provideMutationScope } from '@ngsignal/mutation';
import type { createFakeCustomerServer } from '../../shared/fake-api';

@Component({
  selector: 'app-customer-dialog',
  templateUrl: './customer-dialog.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  // #region code
  // The dialog's own scope: it counts the writes of this component only.
  providers: [provideMutationScope()],
  // #endregion
})
export class CustomerDialog {
  readonly server = input.required<ReturnType<typeof createFakeCustomerServer>>();
  readonly closed = output<void>();
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');

  // #region code
  protected readonly scope = inject(MutationScope);

  protected readonly saveName = mutation(
    (name: string, abortSignal) => this.server().saveName(name, abortSignal),
    { concurrency: 'queue-latest' },
  );

  protected readonly saveEmail = mutation(
    (email: string, abortSignal) => this.server().saveEmail(email, abortSignal),
    { concurrency: 'queue-latest' },
  );

  // A dialog has no canDeactivate: its Close button asks the scope.
  protected close(): void {
    if (!(this.scope.isPending() || this.scope.hasError()) || confirm('Your edits are not saved. Close anyway?')) {
      this.closed.emit();
    }
  }
  // #endregion

  constructor() {
    afterNextRender(() => this.dialog().nativeElement.showModal());
  }
}
