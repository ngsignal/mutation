import { ChangeDetectionStrategy, Component } from '@angular/core';
import { CodeBlock } from '../../shared/code-block';
import { Restartable } from '../../shared/restartable';
import { LateWritesDemo } from './late-writes-demo';
// @ts-expect-error: imported as text, see text-imports.d.ts
import ts from './late-writes-demo.ts' with { loader: 'text' };

@Component({
  selector: 'app-late-writes-page',
  imports: [Restartable, LateWritesDemo, CodeBlock],
  templateUrl: './late-writes-page.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LateWritesPage {
  protected readonly code = { ts: ts as string };
}
