// Office Script 빌드 — 수집기 코드를 Excel 「스크립트 실행」에 붙일 한 파일로 묶고, Office Scripts 제한을 검사한다.
//   node collector/officeScript/build.ts          묶기 + 검사 → office-scripts/*.ts 에 쓴다 (검사에 실패하면 쓰지 않는다)
//   node collector/officeScript/build.ts --check  묶기 + 검사 + office-scripts/*.ts 가 최신인지 확인 (쓰지 않는다)
//
// 묶는 방법 (TypeScript 컴파일러 API — 타입을 지운 JS 가 아니라 타입이 남은 TypeScript 가 필요해서 esbuild 대신 직접 묶는다):
//   1. 진입 파일(script.ts)부터 상대 import 를 따라가 모듈 순서를 정한다 (ESM 평가 순서 = 깊이 우선 후위).
//   2. 진입 파일의 run 에서 시작해 실제로 쓰는 최상위 선언(함수 · 상수 · 클래스 · 인터페이스 · 타입)만 모은다.
//   3. 모듈끼리 · 전역(lib · DOM · Node)과 이름이 겹치거나 Office Scripts 예약어(Excel · ExcelScript · console)면 이름을 바꾼다.
//   4. TypeScript 4.0 · Office Scripts 에서 안 되는 것을 고친다 — 동작은 같다:
//      .at() → arrayAt() · Object.fromEntries → objectFromEntries() · .flatMap() → arrayFlatMap() (ES2019+ 라이브러리)
//      배열 메서드에 함수 이름을 넘김(.map(Number)) → 화살표 함수 ((v) => Number(v)) · 타입 가드는 그대로 유지
//      catch (e) → catch (e: unknown) (암시적 any) · new Array(n) → new Array<T>(n) (any[])
//      Map · Set · 반복자를 for…of · 펼치기(...) → Array.from(…) 로 감싼다 — 런타임이 ES5 로 낮춰 돌리는데 downlevelIteration 이 없어
//      배열 · 문자열만 돈다 (Set 펼치기 → "Invalid array length", Map for…of → 조용히 0번)
//   5. import · export 를 지우고, main(workbook, input) → run(input) 래퍼를 붙인다.
//   6. 모듈 코드의 주석을 지운다 — Office Scripts 런타임은 try/catch 가 든 함수를 (간접으로) 부르는 메서드를 async 로 바꾸는데,
//      메서드 앞에 주석이 있으면 async 를 제자리에 못 붙여 "Unexpected identifier" 로 실패한다 (최상위 문장 앞 주석은 괜찮다).
// 검사: TypeScript 4.0.3 (tools/office-ts, Office Scripts 와 같은 버전) strict · 대상 ES5 (런타임과 같다) · ES2017 라이브러리로 타입 검사 + 금지 문법 검사.
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import ts from 'typescript'

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
export const OUT_DIR = resolve(ROOT, 'office-scripts')
/** Office Scripts 와 같은 TypeScript 4.0.3 — 프로젝트 TypeScript 의 tsc 를 덮어쓰지 않도록 따로 설치한다 (npm run setup:office-scripts) */
export const OFFICE_TS = resolve(ROOT, 'tools', 'office-ts', 'node_modules', 'typescript', 'lib', 'typescript.js')

export interface ScriptSpec {
  name: string
  entry: string
  title: string
}

export const SCRIPTS: readonly ScriptSpec[] = [
  { name: 'collector-script', entry: 'collector/officeScript/script.ts', title: 'collector: HTTP responses in, next HTTP calls (needs: reads and $batch writes) and result out' },
]

export const outFile = (spec: ScriptSpec) => resolve(OUT_DIR, `${spec.name}.ts`)

const RESTRICTED = ['Excel', 'ExcelScript', 'console']
/** 콜백을 첫 인자로 받는 배열 메서드 — Office Scripts 는 화살표 함수만 받는다 */
const CALLBACK_METHODS = new Set(['every', 'filter', 'find', 'findIndex', 'flatMap', 'forEach', 'map', 'reduce', 'reduceRight', 'some', 'sort'])

const PRELUDE: Record<string, string> = {
  arrayAt: `/** Replaces Array.prototype.at (ES2022) */
function arrayAt<T>(list: readonly T[], index: number): T | undefined {
  return list[index < 0 ? list.length + index : index]
}`,
  objectFromEntries: `/** Replaces Object.fromEntries (ES2019) */
function objectFromEntries<T>(entries: Iterable<readonly [PropertyKey, T]>): { [key: string]: T } {
  const out: { [key: string]: T } = {}
  for (const [key, value] of Array.from(entries)) out[String(key)] = value
  return out
}`,
  arrayFlatMap: `/** Replaces Array.prototype.flatMap (ES2019); flattens one level only */
function arrayFlatMap<T, U>(list: readonly T[], fn: (value: T, index: number) => U | readonly U[]): U[] {
  const out: U[] = []
  list.forEach((value, index) => {
    const mapped = fn(value, index)
    if (isReadonlyList(mapped)) mapped.forEach((v) => out.push(v))
    else out.push(mapped)
  })
  return out
}
function isReadonlyList<U>(value: U | readonly U[]): value is readonly U[] {
  return Array.isArray(value)
}`,
}
const PRELUDE_NAMES = [...Object.keys(PRELUDE), 'isReadonlyList']

// ── 묶기 ────────────────────────────────────────────────────────────────────
export interface Bundle {
  text: string
  /** 묶인 모듈 (순서대로, 저장소 기준 경로) */
  modules: string[]
  /** 바꾼 이름: 원래 이름 → 새 이름 (모듈) */
  renamed: string[]
  /** 고친 곳 */
  rewrites: Record<string, number>
}

const rel = (file: string) => relative(ROOT, file).replace(/\\/g, '/')
const where = (node: ts.Node) => {
  const sf = node.getSourceFile()
  const { line, character } = sf.getLineAndCharacterOfPosition(node.getStart(sf))
  return `${rel(sf.fileName)}:${line + 1}:${character + 1}`
}

export function createProgram(entries: string[]): ts.Program {
  const parsed = ts.getParsedCommandLineOfConfigFile(resolve(ROOT, 'tsconfig.tools.json'), {}, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (d) => {
      throw new Error(ts.flattenDiagnosticMessageText(d.messageText, '\n'))
    },
  })
  if (!parsed) throw new Error('could not read tsconfig.tools.json')
  const program = ts.createProgram({ rootNames: entries, options: { ...parsed.options, noEmit: true } })
  const diagnostics = ts.getPreEmitDiagnostics(program)
  if (diagnostics.length)
    throw new Error(
      `source does not type-check:\n${ts.formatDiagnostics(diagnostics, { getCanonicalFileName: (f) => f, getCurrentDirectory: () => ROOT, getNewLine: () => '\n' })}`,
    )
  return program
}

/** 상대 import 를 따라 ESM 평가 순서(깊이 우선 후위)로 모듈을 늘어놓는다 */
function moduleOrder(program: ts.Program, entry: ts.SourceFile): ts.SourceFile[] {
  const order: ts.SourceFile[] = []
  const seen = new Set<string>()
  const visit = (sf: ts.SourceFile) => {
    if (seen.has(sf.fileName)) return
    seen.add(sf.fileName)
    for (const st of sf.statements) {
      if (ts.isExportDeclaration(st) && st.moduleSpecifier) throw new Error(`${where(st)}: re-exports can't be bundled`)
      if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier)) continue
      const spec = st.moduleSpecifier.text
      if (!spec.startsWith('.')) throw new Error(`${where(st)}: package import '${spec}' can't be bundled into an Office Script`)
      const clause = st.importClause
      if (clause && (clause.name || (clause.namedBindings && ts.isNamespaceImport(clause.namedBindings))))
        throw new Error(`${where(st)}: only named imports can be bundled`)
      const target = program.getSourceFile(resolve(dirname(sf.fileName), spec))
      if (!target) throw new Error(`${where(st)}: cannot find '${spec}'`)
      visit(target)
    }
    order.push(sf)
  }
  visit(entry)
  return order
}

/** 최상위 선언 문장이 선언하는 이름 */
function declaredNames(st: ts.Statement): string[] {
  if (ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st) || ts.isInterfaceDeclaration(st) || ts.isTypeAliasDeclaration(st)) {
    if (!st.name) throw new Error(`${where(st)}: anonymous declarations can't be bundled`)
    return [st.name.text]
  }
  if (ts.isVariableStatement(st))
    return st.declarationList.declarations.map((d) => {
      if (!ts.isIdentifier(d.name)) throw new Error(`${where(d)}: top-level destructuring can't be bundled`)
      return d.name.text
    })
  if (ts.isImportDeclaration(st) || (ts.isExportDeclaration(st) && !st.moduleSpecifier)) return []
  throw new Error(`${where(st)}: unsupported top-level statement (${ts.SyntaxKind[st.kind]}) — modules must only declare things`)
}

function isTopLevelDeclaration(decl: ts.Declaration): decl is ts.NamedDeclaration & { name: ts.Identifier } {
  if (ts.isFunctionDeclaration(decl) || ts.isClassDeclaration(decl) || ts.isInterfaceDeclaration(decl) || ts.isTypeAliasDeclaration(decl))
    return !!decl.name && ts.isSourceFile(decl.parent)
  return ts.isVariableDeclaration(decl) && ts.isIdentifier(decl.name) && ts.isVariableStatement(decl.parent.parent) && ts.isSourceFile(decl.parent.parent.parent)
}

/** 전역 이름 (lib · DOM · Node 타입) — 묶은 파일의 최상위 이름이 이것과 겹치면 바꾼다 */
function globalNames(program: ts.Program, checker: ts.TypeChecker, sf: ts.SourceFile): Set<string> {
  const flags = ts.SymbolFlags.Value | ts.SymbolFlags.Type | ts.SymbolFlags.Namespace
  const out = new Set<string>()
  for (const s of checker.getSymbolsInScope(sf, flags)) {
    const decls = s.declarations ?? []
    if (decls.length && decls.every((d) => d.getSourceFile().isDeclarationFile || program.isSourceFileDefaultLibrary(d.getSourceFile()))) out.add(s.name)
  }
  return out
}

export function bundleScript(spec: ScriptSpec, program?: ts.Program): Bundle {
  const entryPath = resolve(ROOT, spec.entry)
  const prog = program ?? createProgram([entryPath])
  const checker = prog.getTypeChecker()
  const entry = prog.getSourceFile(entryPath)
  if (!entry) throw new Error(`cannot find ${spec.entry}`)
  const modules = moduleOrder(prog, entry)
  const inGraph = new Set(modules.map((m) => m.fileName))

  const resolveSymbol = (id: ts.Identifier): ts.Symbol | undefined => {
    const parent = id.parent
    let sym = parent && ts.isShorthandPropertyAssignment(parent) && parent.name === id ? checker.getShorthandAssignmentValueSymbol(parent) : checker.getSymbolAtLocation(id)
    if (sym && sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym)
    return sym
  }
  const topStatement = (node: ts.Node): ts.Statement | undefined => {
    let n = node
    while (n.parent && !ts.isSourceFile(n.parent)) n = n.parent
    return n.parent && inGraph.has(n.parent.fileName) ? (n as ts.Statement) : undefined
  }

  // 2. run 에서 닿는 최상위 문장만
  const run = entry.statements.find((s) => ts.isFunctionDeclaration(s) && s.name?.text === 'run')
  if (!run) throw new Error(`${spec.entry} must declare function run(input: string)`)
  const included = new Set<ts.Statement>([run])
  const queue: ts.Statement[] = [run]
  while (queue.length) {
    const st = queue.pop() as ts.Statement
    declaredNames(st)
    const walk = (node: ts.Node) => {
      if (ts.isIdentifier(node)) {
        for (const d of resolveSymbol(node)?.declarations ?? []) {
          const top = topStatement(d)
          if (top && !ts.isImportDeclaration(top) && !included.has(top)) {
            included.add(top)
            queue.push(top)
          }
        }
      }
      ts.forEachChild(node, walk)
    }
    walk(st)
  }

  // 3. 이름 바꾸기: 진입 모듈이 먼저 이름을 가진다
  const globals = globalNames(prog, checker, entry)
  const reserved = new Set([...RESTRICTED, 'main', ...PRELUDE_NAMES])
  const stem = (sf: ts.SourceFile) => sf.fileName.replace(/^.*\//, '').replace(/\.ts$/, '')
  const taken = new Set<string>()
  const newName = new Map<string, string>()
  const renamed: string[] = []
  for (const sf of [entry, ...modules.filter((m) => m !== entry)]) {
    for (const st of sf.statements) {
      if (!included.has(st)) continue
      for (const name of declaredNames(st)) {
        const key = `${sf.fileName}#${name}`
        if (newName.has(key)) continue
        let target = name
        const keep = sf === entry && name === 'run'
        if (!keep && (taken.has(name) || reserved.has(name) || globals.has(name))) {
          target = `${name}_${stem(sf)}`
          for (let i = 2; taken.has(target) || globals.has(target) || reserved.has(target); i++) target = `${name}_${stem(sf)}${i}`
          renamed.push(`${name} → ${target} (${rel(sf.fileName)})`)
        }
        taken.add(target)
        newName.set(key, target)
      }
    }
  }
  const renameOf = (sym: ts.Symbol | undefined): string | undefined => {
    const decl = sym?.declarations?.find((d) => isTopLevelDeclaration(d) && inGraph.has(d.getSourceFile().fileName))
    if (!decl || !isTopLevelDeclaration(decl)) return undefined
    return newName.get(`${decl.getSourceFile().fileName}#${decl.name.text}`)
  }

  // 4. 고치기
  const used = new Set<string>()
  const rewrites: Record<string, number> = {}
  const count = (what: string) => {
    rewrites[what] = (rewrites[what] ?? 0) + 1
  }
  const isArrayish = (t: ts.Type): boolean => checker.isArrayType(t) || checker.isTupleType(t) || (t.isUnion() && t.types.every(isArrayish))
  /** ES5 의 for…of · 펼치기(...)는 배열 · 문자열만 돈다 (downlevelIteration 없음) */
  const isEs5Iterable = (t: ts.Type): boolean => {
    const c = t.isTypeParameter() ? (checker.getBaseConstraintOfType(t) ?? t) : t
    return isArrayish(c) || (c.flags & ts.TypeFlags.StringLike) !== 0 || (c.isUnion() && c.types.every(isEs5Iterable))
  }
  const arrayFrom = (e: ts.Expression) => f.createCallExpression(f.createPropertyAccessExpression(f.createIdentifier('Array'), 'from'), undefined, [e])
  const f = ts.factory
  /** 최상위 문장의 export 를 뗀다 (한 파일로 묶으면 모듈이 없다) */
  const dropExport = (st: ts.Statement, mods: readonly ts.Modifier[]): ts.Statement => {
    const rest = mods.filter((m) => m.kind !== ts.SyntaxKind.ExportKeyword)
    if (ts.isFunctionDeclaration(st)) return f.updateFunctionDeclaration(st, rest, st.asteriskToken, st.name, st.typeParameters, st.parameters, st.type, st.body)
    if (ts.isVariableStatement(st)) return f.updateVariableStatement(st, rest, st.declarationList)
    if (ts.isClassDeclaration(st)) return f.updateClassDeclaration(st, rest, st.name, st.typeParameters, st.heritageClauses, st.members)
    if (ts.isInterfaceDeclaration(st)) return f.updateInterfaceDeclaration(st, rest, st.name, st.typeParameters, st.heritageClauses, st.members)
    if (ts.isTypeAliasDeclaration(st)) return f.updateTypeAliasDeclaration(st, rest, st.name, st.typeParameters, st.type)
    throw new Error(`cannot drop export from ${ts.SyntaxKind[st.kind]} (${st.getSourceFile()?.fileName ?? '?'})`)
  }
  const transformer: ts.TransformerFactory<ts.SourceFile> = (ctx) => {
    const visit = (node: ts.Node): ts.Node => {
      if (ts.isIdentifier(node)) {
        const to = renameOf(resolveSymbol(node))
        return to && to !== node.text ? f.createIdentifier(to) : node
      }
      if (ts.isShorthandPropertyAssignment(node)) {
        const to = renameOf(checker.getShorthandAssignmentValueSymbol(node))
        if (to && to !== node.name.text) return f.createPropertyAssignment(node.name.text, f.createIdentifier(to))
        return node
      }
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const callee = node.expression
        const method = callee.name.text
        const args = () => node.arguments.map((a) => ts.visitNode(a, visit) as ts.Expression)
        if (method === 'fromEntries' && ts.isIdentifier(callee.expression) && callee.expression.text === 'Object') {
          used.add('objectFromEntries')
          count('Object.fromEntries → objectFromEntries')
          return f.createCallExpression(f.createIdentifier('objectFromEntries'), undefined, args())
        }
        if (isArrayish(checker.getTypeAtLocation(callee.expression))) {
          const receiver = ts.visitNode(callee.expression, visit) as ts.Expression
          if (method === 'at') {
            used.add('arrayAt')
            count('.at() → arrayAt()')
            return f.createCallExpression(f.createIdentifier('arrayAt'), undefined, [receiver, ...args()])
          }
          if (CALLBACK_METHODS.has(method)) {
            const callArgs = node.arguments.map((a, i) => (i === 0 && !ts.isArrowFunction(a) ? arrowWrapper(a) : (ts.visitNode(a, visit) as ts.Expression)))
            if (method === 'flatMap') {
              used.add('arrayFlatMap')
              count('.flatMap() → arrayFlatMap()')
              return f.createCallExpression(f.createIdentifier('arrayFlatMap'), undefined, [receiver, ...callArgs])
            }
            return f.updateCallExpression(node, f.updatePropertyAccessExpression(callee, receiver, callee.name), node.typeArguments, callArgs)
          }
        }
      }
      if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'Array' && !node.typeArguments) {
        const decl = node.parent
        if (!ts.isVariableDeclaration(decl) || !decl.type || !ts.isArrayTypeNode(decl.type)) throw new Error(`${where(node)}: new Array() needs a typed declaration (T[])`)
        count('new Array(n) → new Array<T>(n)')
        return f.updateNewExpression(node, node.expression, [ts.visitNode(decl.type.elementType, visit) as ts.TypeNode], node.arguments?.map((a) => ts.visitNode(a, visit) as ts.Expression))
      }
      if (ts.isForOfStatement(node) && !isEs5Iterable(checker.getTypeAtLocation(node.expression))) {
        count('for…of Map · Set · iterator → Array.from()')
        return f.updateForOfStatement(
          node,
          node.awaitModifier,
          ts.visitNode(node.initializer, visit) as ts.ForInitializer,
          arrayFrom(ts.visitNode(node.expression, visit) as ts.Expression),
          ts.visitNode(node.statement, visit) as ts.Statement,
        )
      }
      if (ts.isSpreadElement(node) && !isEs5Iterable(checker.getTypeAtLocation(node.expression))) {
        count('...Map · Set · iterator → ...Array.from()')
        return f.updateSpreadElement(node, arrayFrom(ts.visitNode(node.expression, visit) as ts.Expression))
      }
      if (ts.isCatchClause(node) && node.variableDeclaration && !node.variableDeclaration.type) {
        const v = node.variableDeclaration
        count('catch (e) → catch (e: unknown)')
        return f.updateCatchClause(
          node,
          f.updateVariableDeclaration(v, ts.visitNode(v.name, visit) as ts.BindingName, undefined, f.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword), undefined),
          ts.visitNode(node.block, visit) as ts.Block,
        )
      }
      return ts.visitEachChild(node, visit, ctx)
    }

    /** 배열 메서드에 넘긴 함수 이름 → 같은 인자를 넘기는 화살표 함수. 타입 가드(v is T)는 그대로 둔다 */
    const arrowWrapper = (arg: ts.Expression): ts.ArrowFunction => {
      if (!ts.isIdentifier(arg) && !ts.isPropertyAccessExpression(arg)) throw new Error(`${where(arg)}: pass an arrow function to array methods (Office Scripts)`)
      const sigs = checker.getTypeAtLocation(arg).getCallSignatures()
      if (sigs.length !== 1) throw new Error(`${where(arg)}: wrap this callback in an arrow function by hand (it has ${sigs.length} signatures)`)
      const sig = sigs[0]
      const decl = sig.getDeclaration() as ts.SignatureDeclaration | undefined
      if (decl?.parameters.some((p) => p.dotDotDotToken)) throw new Error(`${where(arg)}: wrap this rest-parameter callback by hand`)
      const names = sig.getParameters().map((_, i) => `arg${i}`)
      // 받는 쪽이 any[] 이면(예: Array.isArray 로 좁힌 unknown) 화살표 매개변수가 암시적 any 가 된다 → 원래 함수의 매개변수 타입을 붙인다
      const expected = checker.getContextualType(arg)?.getCallSignatures()[0]
      const paramType = (i: number): ts.TypeNode | undefined => {
        const p = expected?.getParameters()[i]
        if (!p || !(checker.getTypeOfSymbolAtLocation(p, arg).flags & ts.TypeFlags.Any)) return undefined
        const declared = decl?.parameters[i]?.type
        if (!declared) throw new Error(`${where(arg)}: this callback would get an any parameter — wrap it by hand with a typed parameter`)
        return ts.visitNode(declared, visit) as ts.TypeNode
      }
      let returnType: ts.TypeNode | undefined
      const predicate = checker.getTypePredicateOfSignature(sig)
      if (predicate && predicate.kind === ts.TypePredicateKind.Identifier) {
        const node = decl?.type
        if (!node || !ts.isTypePredicateNode(node) || !node.type) throw new Error(`${where(arg)}: cannot copy the type guard of this callback`)
        returnType = f.createTypePredicateNode(undefined, names[predicate.parameterIndex], ts.visitNode(node.type, visit) as ts.TypeNode)
      }
      count('callback name → arrow function')
      return f.createArrowFunction(
        undefined,
        undefined,
        names.map((n, i) => f.createParameterDeclaration(undefined, undefined, n, undefined, paramType(i))),
        returnType,
        f.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
        f.createCallExpression(ts.visitNode(arg, visit) as ts.Expression, undefined, names.map((n) => f.createIdentifier(n))),
      )
    }

    return (sf) => {
      const statements: ts.Statement[] = []
      for (const st of sf.statements) {
        if (!included.has(st) || ts.isImportDeclaration(st) || ts.isExportDeclaration(st)) continue
        const out = ts.visitNode(st, visit) as ts.Statement
        const mods = ts.canHaveModifiers(out) ? ts.getModifiers(out) : undefined
        statements.push(mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ? dropExport(out, mods) : out)
      }
      return f.updateSourceFile(sf, statements)
    }
  }

  // 6. 주석을 지운다 (머리말 · 모듈 구분 줄 · main · 도우미 함수 앞 주석은 최상위라 그대로 둔다)
  const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed, removeComments: true })
  const chunks: string[] = []
  const bundled: string[] = []
  for (const sf of modules) {
    if (!sf.statements.some((s) => included.has(s))) continue
    const result = ts.transform(sf, [transformer])
    const label = basename(sf.fileName).replace(/\.ts$/, '')
    chunks.push(`// ─── ${label} ${'─'.repeat(Math.max(4, 72 - label.length))}\n${printer.printFile(result.transformed[0]).trimEnd()}`)
    result.dispose()
    bundled.push(rel(sf.fileName))
  }
  if (used.has('arrayFlatMap')) used.add('isReadonlyList')
  const prelude = Object.keys(PRELUDE)
    .filter((k) => used.has(k))
    .map((k) => PRELUDE[k])

  const text = [
    banner(spec),
    `/** Entry point for Excel "Run script". The calculation is run(input); to move it to a workflow Code node, call run only (workbook is not used) */
async function main(workbook: ExcelScript.Workbook, input: string): Promise<string> {
  return run(input)
}`,
    ...(prelude.length ? [`// ─── Standard functions missing in Office Scripts (TypeScript 4.0, ES2017) ${'─'.repeat(20)}\n${prelude.join('\n\n')}`] : []),
    ...chunks,
  ].join('\n\n')
  return { text: `${text}\n`, modules: bundled, renamed, rewrites }
}

function banner(spec: ScriptSpec): string {
  return `// FinOps ${spec.title}
// Generated file: do not edit. Paste the whole file into the Office Script "FinOps Collector".
// Setup and usage: see Consumption-Central-App-Build-Guide.html
// Code comments are removed (Office Scripts runtime limit: comments before methods).
// Input and output: JSON strings. No external calls (fetch) and no workbook access; the workflow's HTTP nodes do all HTTP.`
}

// ── Office Scripts 검사 (TypeScript 4.0.3) ─────────────────────────────────
type TS = typeof ts
let officeTs: TS | undefined

export function loadOfficeTypeScript(): TS {
  if (officeTs) return officeTs
  if (!existsSync(OFFICE_TS)) throw new Error(`TypeScript 4.0.3 (Office Scripts) is not installed — run: npm run setup:office-scripts`)
  const load = createRequire(import.meta.url)
  const loaded = load(OFFICE_TS) as TS
  if (loaded.version !== '4.0.3') throw new Error(`tools/office-ts has TypeScript ${loaded.version}, expected 4.0.3 — run: npm run setup:office-scripts`)
  officeTs = loaded
  return loaded
}

/** Office Scripts 런타임이 주는 ExcelScript 네임스페이스 대신 (main 의 매개변수 타입만 쓴다) */
const EXCEL_STUB = `declare namespace ExcelScript {
  interface Workbook {
    getName(): string
  }
}
`

/**
 * Office Scripts 제한 검사. 문제 목록을 돌려준다 (빈 목록 = 통과).
 * - TypeScript 4.0.3 strict 타입 검사 (대상 ES5 — 런타임이 ES5 로 낮춰 돌린다: Map · Set · 반복자 for…of · 펼치기는 오류 · ES2017 표준 라이브러리 · DOM · Node 없음 → 없는 API 를 쓰면 오류)
 * - any 금지: any 키워드 · any 타입 변수 · 매개변수
 * - 금지 문법: eval · Function · import · export · require · import.meta · fetch · XMLHttpRequest · Excel · ExcelScript(main 의 타입 외) · console
 * - 배열 메서드 콜백은 화살표 함수만
 * - 런타임의 async 바꾸기: try/catch 가 든 함수와 그 함수를 (간접으로) 부르는 함수는 런타임이 async 로 바꾸고 호출에 await 를 넣는다.
 *   → 메서드(클래스 · 객체 리터럴) 앞 주석 금지 (async 를 못 붙여 "Unexpected identifier"), 생성자 · 접근자는 그런 함수를 부르면 안 된다 (async 불가)
 * - function main(workbook: ExcelScript.Workbook, input: string)
 */
export function checkOfficeScript(text: string): string[] {
  const t = loadOfficeTypeScript()
  const dir = resolve(ROOT, 'office-scripts', '.check').replace(/\\/g, '/')
  const scriptPath = `${dir}/script.ts`
  const files = new Map<string, string>([
    [scriptPath, text],
    [`${dir}/excelscript.d.ts`, EXCEL_STUB],
  ])
  const options: ts.CompilerOptions = {
    strict: true,
    noEmit: true,
    target: t.ScriptTarget.ES5,
    lib: ['lib.es2017.d.ts'],
    types: [],
    typeRoots: [],
    noImplicitReturns: false,
  }
  const host = t.createCompilerHost(options)
  const norm = (p: string) => p.replace(/\\/g, '/').toLowerCase()
  const virtual = (p: string) => [...files.keys()].find((k) => norm(k) === norm(p))
  const getSourceFile = host.getSourceFile.bind(host)
  host.getSourceFile = (name, languageVersion, onError) => {
    const v = virtual(name)
    return v ? t.createSourceFile(v, files.get(v) ?? '', languageVersion, true) : getSourceFile(name, languageVersion, onError)
  }
  const fileExists = host.fileExists.bind(host)
  host.fileExists = (name) => !!virtual(name) || fileExists(name)
  const readFile = host.readFile.bind(host)
  host.readFile = (name) => {
    const v = virtual(name)
    return v ? files.get(v) : readFile(name)
  }
  const program = t.createProgram([...files.keys()], options, host)
  const sf = program.getSourceFile(scriptPath)
  if (!sf) throw new Error('internal: script source missing')
  const lines = text.split('\n')
  const at = (pos: number) => {
    const { line, character } = sf.getLineAndCharacterOfPosition(pos)
    return `${line + 1}:${character + 1}  ${(lines[line] ?? '').trim().slice(0, 140)}`
  }
  const problems: string[] = []
  for (const d of t.getPreEmitDiagnostics(program)) {
    const msg = t.flattenDiagnosticMessageText(d.messageText, '\n')
    problems.push(d.file && d.start !== undefined ? `TS${d.code} ${msg}\n    at ${at(d.start)}` : `TS${d.code} ${msg}`)
  }

  const checker = program.getTypeChecker()
  const K = t.SyntaxKind
  const forbidden = new Set(['eval', 'Function', 'require', 'fetch', 'XMLHttpRequest', 'console', 'Excel', 'process', 'globalThis'])
  const isAny = (node: ts.Node) => (checker.getTypeAtLocation(node).flags & t.TypeFlags.Any) !== 0
  const isPropertyName = (id: ts.Identifier) => {
    const p = id.parent
    return (
      (t.isPropertyAccessExpression(p) && p.name === id) ||
      (t.isQualifiedName(p) && p.right === id) ||
      ((t.isPropertyAssignment(p) || t.isPropertySignature(p) || t.isPropertyDeclaration(p) || t.isMethodDeclaration(p) || t.isMethodSignature(p)) && p.name === id)
    )
  }
  let main: ts.FunctionDeclaration | undefined
  // try/catch 에 닿는 호출 경로 (fn → … → try/catch 가 든 함수). 없으면 빈 배열
  const declName = (fn: ts.Node): string => {
    const name = (fn as ts.NamedDeclaration).name
    if (name && t.isIdentifier(name)) return name.text
    if (t.isConstructorDeclaration(fn)) return `constructor of ${fn.parent.name?.text ?? 'class'}`
    if ((t.isArrowFunction(fn) || t.isFunctionExpression(fn)) && t.isVariableDeclaration(fn.parent) && t.isIdentifier(fn.parent.name)) return fn.parent.name.text
    return '(function)'
  }
  const tryPaths = new Map<ts.Node, string[] | null>()
  // 런타임처럼 함수마다 따로 본다: 안쪽 함수(콜백)의 try/catch 는 바깥 함수를 async 로 만들지 않는다 (콜백만 async 가 된다)
  const tryPath = (fn: ts.SignatureDeclaration): string[] => {
    const known = tryPaths.get(fn)
    if (known !== undefined) return known ?? []
    tryPaths.set(fn, null)
    let found: string[] = []
    const visit = (n: ts.Node): void => {
      if (found.length || (n !== fn && t.isFunctionLike(n))) return
      if (t.isTryStatement(n)) {
        found = [declName(fn)]
        return
      }
      if (t.isCallExpression(n) || t.isNewExpression(n)) {
        const callee = checker.getResolvedSignature(n)?.declaration
        if (callee && callee !== fn && !t.isJSDocSignature(callee) && callee.getSourceFile() === sf && 'body' in callee && callee.body) {
          const sub = tryPath(callee)
          if (sub.length) found = [declName(fn), ...sub]
        }
      }
      if (!found.length) t.forEachChild(n, visit)
    }
    if ('body' in fn && fn.body) visit(fn.body)
    tryPaths.set(fn, found)
    return found
  }
  const isAsyncFn = (fn: ts.Node) => !!(fn as { modifiers?: readonly ts.Node[] }).modifiers?.some((m) => m.kind === K.AsyncKeyword)
  /** async 가 아닌데 런타임이 async 로 바꿀 함수 → 그 경로 */
  const madeAsync = (fn: ts.Node): string[] => (t.isFunctionLike(fn) && 'body' in fn && fn.body && !isAsyncFn(fn) ? tryPath(fn) : [])
  /** 그 자리에서 바로 부르는가 (f() · this.f() · new F()) */
  const isCallee = (n: ts.Node) => {
    let x = n
    if (t.isPropertyAccessExpression(x.parent) && x.parent.name === x) x = x.parent
    while (t.isParenthesizedExpression(x.parent)) x = x.parent
    return (t.isCallExpression(x.parent) || t.isNewExpression(x.parent)) && x.parent.expression === x
  }
  /** 이름이 가리키는 함수 (함수 · 메서드 선언, 또는 화살표 · 함수 식을 담은 변수 · 속성) */
  const fnOf = (decl: ts.Declaration | undefined): ts.Node | undefined => {
    if (!decl || decl.getSourceFile() !== sf) return undefined
    if (t.isFunctionDeclaration(decl) || t.isMethodDeclaration(decl)) return decl
    if ((t.isVariableDeclaration(decl) || t.isPropertyDeclaration(decl) || t.isPropertyAssignment(decl)) && decl.initializer && (t.isArrowFunction(decl.initializer) || t.isFunctionExpression(decl.initializer)))
      return decl.initializer
    return undefined
  }
  const notAwaited = 'Office Scripts makes it async, but whoever calls it later (forEach, a callback parameter) does not wait for the Promise; use a for loop, or declare it async and await it'
  const walk = (node: ts.Node) => {
    const add = (what: string) => problems.push(`${what}\n    at ${at(node.getStart(sf))}`)
    if (node.kind === K.AnyKeyword) add('explicit any')
    if ((t.isVariableDeclaration(node) || t.isParameter(node) || t.isBindingElement(node) || t.isPropertyDeclaration(node)) && t.isIdentifier(node.name) && isAny(node.name))
      add(`implicit any: ${node.name.text}`)
    if (t.isIdentifier(node) && !isPropertyName(node)) {
      if (forbidden.has(node.text)) add(`forbidden identifier: ${node.text}`)
      if (node.text === 'ExcelScript' && !(t.isQualifiedName(node.parent) && node.parent.left === node && t.isTypeReferenceNode(node.parent.parent)))
        add('ExcelScript may only appear in the type of main(workbook)')
    }
    if (t.isMetaProperty(node)) add('import.meta')
    if (t.isImportDeclaration(node) || t.isImportEqualsDeclaration(node) || t.isExportDeclaration(node) || t.isExportAssignment(node)) add('import / export')
    if (node.kind === K.ExportKeyword) add('export modifier')
    if (t.isCallExpression(node) && node.expression.kind === K.ImportKeyword) add('dynamic import()')
    if (t.isCallExpression(node) && t.isPropertyAccessExpression(node.expression) && CALLBACK_METHODS.has(node.expression.name.text)) {
      const first = node.arguments[0]
      if (first && !t.isArrowFunction(first)) add(`array method .${node.expression.name.text}() needs an arrow function callback`)
    }
    if (t.isMethodDeclaration(node) && t.getLeadingCommentRanges(sf.text, node.pos)?.length)
      add(`comment before method ${declName(node)} — Office Scripts then cannot make it async ("Unexpected identifier" at run time); move the comment inside the method`)
    if ((t.isConstructorDeclaration(node) || t.isGetAccessor(node) || t.isSetAccessor(node)) && node.body) {
      const path = tryPath(node)
      if (path.length) add(`${t.isConstructorDeclaration(node) ? 'constructor' : 'accessor'} reaches try/catch (${path.join(' → ')}) — Office Scripts makes such calls async, which a ${t.isConstructorDeclaration(node) ? 'constructor' : 'getter / setter'} cannot be`)
    }
    if ((t.isArrowFunction(node) || t.isFunctionExpression(node)) && !isCallee(node) && !((t.isVariableDeclaration(node.parent) || t.isPropertyDeclaration(node.parent)) && node.parent.initializer === node)) {
      const path = madeAsync(node)
      if (path.length) add(`function value reaches try/catch (${path.join(' → ')}) — ${notAwaited}`)
    }
    if (t.isIdentifier(node) && !isCallee(node) && !t.isTypeQueryNode(node.parent)) {
      const shorthand = t.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
      // 선언의 이름 자체 (function parse · take() · 매개변수 등) — obj.parse 의 parse 는 값으로 읽히는 쪽이라 제외하지 않는다
      const named = !shorthand && (node.parent as ts.NamedDeclaration).name === node && !t.isPropertyAccessExpression(node.parent) && !t.isQualifiedName(node.parent)
      const sym = shorthand ? checker.getShorthandAssignmentValueSymbol(node.parent) : named ? undefined : checker.getSymbolAtLocation(node)
      const fn = fnOf(sym?.valueDeclaration)
      const path = fn ? madeAsync(fn) : []
      if (path.length) add(`${node.text} reaches try/catch (${path.join(' → ')}) and is passed as a value — ${notAwaited}`)
    }
    if (t.isFunctionDeclaration(node) && node.name?.text === 'main' && t.isSourceFile(node.parent)) main = node
    t.forEachChild(node, walk)
  }
  walk(sf)
  if (!main) problems.push('missing top-level function main(workbook: ExcelScript.Workbook, input: string)')
  else {
    const [wb, input] = main.parameters
    const typeText = (p: ts.ParameterDeclaration | undefined) => (p?.type ? p.type.getText(sf) : '')
    if (main.parameters.length !== 2 || typeText(wb) !== 'ExcelScript.Workbook' || typeText(input) !== 'string')
      problems.push('main must be main(workbook: ExcelScript.Workbook, input: string)')
  }
  problems.push(...es5Problems(t, text, sf, (fn) => tryPath(fn).length > 0, (call) => {
    const callee = checker.getResolvedSignature(call)?.declaration
    return !!callee && !t.isJSDocSignature(callee) && callee.getSourceFile() === sf && 'body' in callee && !!callee.body && tryPath(callee).length > 0
  }))
  return problems
}

/**
 * 런타임처럼 바꿔 본다 — try/catch 에 닿는 함수에 async, 그 호출에 await 를 넣고 TypeScript 4.0.3 으로 ES5 로 낮춘다.
 * 그 결과에서 TypeScript 4.0 의 ES5 변환 버그를 찾는다: await 가 있는 루프 몸통을 함수(_loop)로 빼면 ?? · ?. 의 임시 변수(_a …)가
 * 그 함수의 제너레이터 상태 변수와 이름이 겹쳐 덮어쓴다 ("Cannot read properties of undefined (reading 'push')").
 */
function es5Problems(t: TS, text: string, sf: ts.SourceFile, isAsync: (fn: ts.SignatureDeclaration) => boolean, awaits: (call: ts.CallExpression) => boolean): string[] {
  const edits: [number, string][] = []
  const visit = (node: ts.Node): void => {
    if (
      (t.isFunctionDeclaration(node) || t.isFunctionExpression(node) || t.isArrowFunction(node) || t.isMethodDeclaration(node)) &&
      node.body &&
      !node.modifiers?.some((m) => m.kind === t.SyntaxKind.AsyncKeyword) &&
      isAsync(node)
    )
    {
      edits.push([t.isMethodDeclaration(node) ? node.name.getStart(sf) : node.getStart(sf), 'async '])
      if (node.type) edits.push([node.type.getStart(sf), 'Promise<'], [node.type.getEnd(), '>'])
    }
    if (t.isCallExpression(node) && !t.isAwaitExpression(node.parent) && awaits(node)) edits.push([node.getStart(sf), '(await '], [node.getEnd(), ')'])
    t.forEachChild(node, visit)
  }
  visit(sf)
  let simulated = text
  for (const [pos, insert] of edits.sort((a, b) => b[0] - a[0])) simulated = simulated.slice(0, pos) + insert + simulated.slice(pos)
  const out = t.transpileModule(simulated, { compilerOptions: { target: t.ScriptTarget.ES5, module: t.ModuleKind.ESNext, removeComments: true }, reportDiagnostics: true })
  const problems = (out.diagnostics ?? []).map((d) => `ES5 (as run by Office Scripts): TS${d.code} ${t.flattenDiagnosticMessageText(d.messageText, '\n')}`)
  const js = t.createSourceFile('script.js', out.outputText, t.ScriptTarget.ES5, true)
  const owner = (node: ts.Node): string => {
    for (let p = node.parent; p; p = p.parent) {
      if ((t.isFunctionDeclaration(p) || t.isMethodDeclaration(p)) && p.name) return p.name.getText(js)
      if (t.isVariableDeclaration(p) && t.isIdentifier(p.name) && !p.name.text.startsWith('_loop_')) return p.name.text
    }
    return '(top level)'
  }
  const find = (node: ts.Node): void => {
    const fn = t.isCallExpression(node) && t.isIdentifier(node.expression) && node.expression.text === '__generator' ? node.arguments[1] : undefined
    const state = fn && t.isFunctionExpression(fn) && fn.parameters[0] && t.isIdentifier(fn.parameters[0].name) ? fn.parameters[0].name.text : undefined
    if (fn && state) {
      const scan = (n: ts.Node): void => {
        if (n !== fn && t.isFunctionLike(n)) return
        if (t.isBinaryExpression(n) && n.operatorToken.kind === t.SyntaxKind.EqualsToken && t.isIdentifier(n.left) && n.left.text === state)
          problems.push(
            `ES5 (as run by Office Scripts): in ${owner(node)} a temporary overwrites the async state ${state} (${n.getText(js).slice(0, 80)}) — a loop with await whose body a callback captures, plus ?? / ?. in it; move the callback out of the loop`,
          )
        t.forEachChild(n, scan)
      }
      scan(fn)
    }
    t.forEachChild(node, find)
  }
  find(js)
  return problems
}

// ── Node 에서 실행 (테스트 · 측정) ──────────────────────────────────────────
export interface LoadedScript {
  main: (workbook: unknown, input: string) => Promise<string>
  run: (input: string) => Promise<string>
}

/**
 * 묶은 스크립트를 Node 에서 실행할 수 있게 불러온다 (TypeScript → JavaScript 만, 타입 검사는 checkOfficeScript).
 * 런타임처럼 ES5 로 낮춘다 — Map · Set for…of 가 0번 도는 것 같은 차이를 테스트가 잡게. TypeScript 4.0.3 이 있으면 그것으로 (런타임과 같은 도우미).
 */
export function loadScript(text: string): LoadedScript {
  const tsc = existsSync(OFFICE_TS) ? loadOfficeTypeScript() : ts
  const options = { target: tsc.ScriptTarget.ES5, module: tsc.ModuleKind.ESNext, removeComments: true, ...(tsc === ts ? { ignoreDeprecations: '6.0' } : {}) }
  const js = tsc.transpileModule(text, { compilerOptions: options }).outputText
  const factory = new Function(`"use strict";\n${js}\nreturn { main, run };`) as () => LoadedScript
  return factory()
}

// ── CLI ─────────────────────────────────────────────────────────────────────
export interface BuildReport {
  spec: ScriptSpec
  bundle: Bundle
  problems: string[]
  stale: boolean
}

/** Git may check the generated files out with CRLF (core.autocrlf) — compare ignoring line endings. */
export function sameText(a: string, b: string): boolean {
  return a.replace(/\r\n/g, '\n') === b.replace(/\r\n/g, '\n')
}

export function buildAll(write: boolean): BuildReport[] {
  const program = createProgram(SCRIPTS.map((s) => resolve(ROOT, s.entry)))
  const reports: BuildReport[] = []
  for (const spec of SCRIPTS) {
    const bundle = bundleScript(spec, program)
    const problems = checkOfficeScript(bundle.text)
    const file = outFile(spec)
    const current = existsSync(file) ? readFileSync(file, 'utf8') : undefined
    const stale = current === undefined || !sameText(current, bundle.text)
    if (write && !problems.length && stale) {
      mkdirSync(OUT_DIR, { recursive: true })
      writeFileSync(file, bundle.text)
    }
    reports.push({ spec, bundle, problems, stale: write && !problems.length ? false : stale })
  }
  return reports
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const check = process.argv.includes('--check')
  let failed = false
  try {
    for (const r of buildAll(!check)) {
      const kb = (Buffer.byteLength(r.bundle.text) / 1024).toFixed(1)
      const lines = r.bundle.text.split('\n').length
      process.stdout.write(`${rel(outFile(r.spec))}: ${kb} KB, ${lines} lines, ${r.bundle.modules.length} modules\n`)
      for (const [what, n] of Object.entries(r.bundle.rewrites)) process.stdout.write(`  rewrite  ${what} ×${n}\n`)
      for (const n of r.bundle.renamed) process.stdout.write(`  rename   ${n}\n`)
      if (r.problems.length) {
        failed = true
        process.stdout.write(`  ✖ ${r.problems.length} Office Scripts problem(s):\n${r.problems.map((p) => `    ${p}`).join('\n')}\n`)
      } else process.stdout.write('  ✔ Office Scripts check passed (TypeScript 4.0.3 strict · ES5 target · ES2017 lib · no any · arrow callbacks · no forbidden syntax · no comment before methods · no un-awaited async callbacks)\n')
      if (check && r.stale) {
        failed = true
        process.stdout.write(`  ✖ ${rel(outFile(r.spec))} is out of date — run: npm run build:office-scripts\n`)
      }
    }
  } catch (e) {
    failed = true
    process.stdout.write(`✖ ${e instanceof Error ? e.message : String(e)}\n`)
  }
  process.exitCode = failed ? 1 : 0
}
