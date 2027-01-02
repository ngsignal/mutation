import ts from 'typescript';

const root = process.cwd();

/** An app's file, next to the entry points. */
export const consumer = `${root}/src/consumer.ts`;

/** Opens `code` in an editor, as the content of `consumer`. */
export function openInEditor(code: string): ts.LanguageService {
  const readFile = (file: string) => (file === consumer ? code : ts.sys.readFile(file));
  return ts.createLanguageService({
    getScriptFileNames: () => [consumer],
    getScriptVersion: () => '1',
    getScriptSnapshot: (file) => {
      const text = readFile(file);
      return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
    },
    getCompilationSettings: () => ({
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true,
      skipLibCheck: true,
      types: [],
    }),
    getCurrentDirectory: () => root,
    getDefaultLibFileName: ts.getDefaultLibFilePath,
    fileExists: (file) => file === consumer || ts.sys.fileExists(file),
    readFile,
    directoryExists: ts.sys.directoryExists,
    getDirectories: ts.sys.getDirectories,
  });
}
