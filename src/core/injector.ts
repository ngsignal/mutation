import { assertInInjectionContext, inject, Injector } from '@angular/core';

/**
 * Lets `options.injector` stand in for an injection context, the way `resource()` does. Without
 * either, the error names `debugFn`. Not exported from any entry point.
 */
export function resolveInjector(options: { injector?: Injector }, debugFn: Parameters<typeof assertInInjectionContext>[0]): Injector {
  if (options.injector) {
    return options.injector;
  }
  assertInInjectionContext(debugFn);
  return inject(Injector);
}
