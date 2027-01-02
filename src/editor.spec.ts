// @vitest-environment node
import ts from 'typescript';
import { consumer, openInEditor } from './testing/editor';

describe('documentation shown by an editor', () => {
  it.each(['index', 'http/index', 'rxjs-interop/index'])('describes every public member: %s', (entry) => {
    const program = openInEditor(`import './${entry}.js';`).getProgram()!;
    const checker = program.getTypeChecker();

    const isDocumented = (documented: ts.Symbol | ts.Signature): boolean => {
      const tags = 'getJsDocTags' in documented ? documented.getJsDocTags(checker) : [];
      return documented.getDocumentationComment(checker).length > 0 || tags.some(({ name }) => name === 'example' || name === 'returns');
    };
    /** An editor shows the signature it calls, e.g. `httpMutation.text()`, not the property that holds it. */
    const isDescribed = (symbol: ts.Symbol): boolean => {
      const signatures = checker.getTypeOfSymbol(symbol).getCallSignatures();
      return signatures.some(({ declaration }) => declaration && ts.isCallSignatureDeclaration(declaration))
        ? signatures.some(isDocumented)
        : isDocumented(symbol);
    };
    const isOwn = ({ declarations = [] }: ts.Symbol): boolean =>
      declarations.some(
        (declaration) =>
          declaration.getSourceFile().fileName.includes('/src/') &&
          !(ts.getCombinedModifierFlags(declaration) & (ts.ModifierFlags.Override | ts.ModifierFlags.Private)) &&
          !(ts.isPropertySignature(declaration) && ts.isComputedPropertyName(declaration.name)),
      );
    /** A union documents itself as a whole, unless it is made of interfaces. */
    const membersOf = (symbol: ts.Symbol): ts.Symbol[] => {
      const type = symbol.flags & ts.SymbolFlags.Type ? checker.getDeclaredTypeOfSymbol(symbol) : checker.getTypeOfSymbol(symbol);
      const parts = type.isUnion() ? type.types.filter((part) => part.isIntersection() || part.isClassOrInterface()) : [type];
      return parts.flatMap((part) => part.getProperties()).filter(isOwn);
    };

    const exported = checker
      .getExportsOfModule(checker.getSymbolAtLocation(program.getSourceFile(consumer.replace('consumer', entry))!)!)
      .map((symbol) => (symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol));
    const undescribed = exported.flatMap((symbol) => [
      ...(isDescribed(symbol) ? [] : [symbol.name]),
      ...membersOf(symbol).filter((member) => !isDescribed(member)).map((member) => `${symbol.name}.${member.name}`),
    ]);

    expect(exported).not.toEqual([]);
    expect([...new Set(undescribed)]).toEqual([]);
  });
});

describe('settings suggested by an editor', () => {
  it.each([
    ['queue', ['key', 'queue']],
    ['queue-latest', ['debounce', 'key', 'maxWait', 'queue']],
    ['drop', ['key']],
  ])("only suggests what mode: '%s' reads", (mode, settings) => {
    const code = `import { mutation } from './index.js';
      mutation((id: string) => Promise.resolve(id), { concurrency: { mode: '${mode}',  } });`;
    const suggested = openInEditor(code).getCompletionsAtPosition(consumer, code.indexOf(',  }') + 2, {});

    expect(suggested?.entries.map(({ name }) => name).sort()).toEqual(settings);
  });
});
