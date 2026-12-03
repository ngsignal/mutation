import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { CodeBlock } from '../../shared/code-block';
import { Restartable } from '../../shared/restartable';
import documentPanelHtml from './document-panel.html' with { loader: 'text' };
// @ts-expect-error: imported as text, see text-imports.d.ts
import documentPanelTs from './document-panel.ts' with { loader: 'text' };
import { InvoiceDemo } from './invoice-demo';
import invoiceHtml from './invoice-demo.html' with { loader: 'text' };
// @ts-expect-error: imported as text, see text-imports.d.ts
import invoiceTs from './invoice-demo.ts' with { loader: 'text' };
// @ts-expect-error: imported as text, see text-imports.d.ts
import guard from './leave-guard.ts' with { loader: 'text' };
import { NestedDemo } from './nested-demo';
import nestedHtml from './nested-demo.html' with { loader: 'text' };
// @ts-expect-error: imported as text, see text-imports.d.ts
import nestedTs from './nested-demo.ts' with { loader: 'text' };

export type OnLeave = 'ask' | 'wait';

@Component({
  selector: 'app-leaving-page',
  imports: [Restartable, InvoiceDemo, NestedDemo, CodeBlock],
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
    documentPanelTs: documentPanelTs as string,
    documentPanelHtml,
    nestedTs: nestedTs as string,
    nestedHtml,
  };
}
