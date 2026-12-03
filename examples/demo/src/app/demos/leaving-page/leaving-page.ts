import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { CodeBlock } from '../../shared/code-block';
import { Restartable } from '../../shared/restartable';
import { CustomerDemo } from './customer-demo';
import dialogHtml from './customer-dialog.html' with { loader: 'text' };
// @ts-expect-error: imported as text, see text-imports.d.ts
import dialogTs from './customer-dialog.ts' with { loader: 'text' };
import { InvoiceDemo } from './invoice-demo';
import invoiceHtml from './invoice-demo.html' with { loader: 'text' };
// @ts-expect-error: imported as text, see text-imports.d.ts
import invoiceTs from './invoice-demo.ts' with { loader: 'text' };
// @ts-expect-error: imported as text, see text-imports.d.ts
import guard from './leave-guard.ts' with { loader: 'text' };

export type OnLeave = 'ask' | 'wait';

@Component({
  selector: 'app-leaving-page',
  imports: [Restartable, InvoiceDemo, CustomerDemo, CodeBlock],
  templateUrl: './leaving-page.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LeavingPage {
  /** Read by the route's guard (`leave-guard.ts`). */
  readonly onLeave = signal<OnLeave>('ask');

  protected readonly code = {
    guard: guard as string,
    invoiceTs: invoiceTs as string,
    invoiceHtml,
    dialogTs: dialogTs as string,
    dialogHtml,
  };
}
