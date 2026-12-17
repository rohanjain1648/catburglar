import { createHash } from "node:crypto";
import ts from "typescript";

export interface Mutant {
  id: string;
  file: string;
  line: number;
  kind: MutantKind;
  label: string;
  functionName: string;
  start: number;
  end: number;
  original: string;
  replacement: string;
  before: string;
  after: string;
}
export type MutantKind =
  | "boundary" | "comparison" | "arithmetic" | "logic" | "boolean"
  | "number" | "negation" | "return" | "statement";
type Candidate = Omit<Mutant, "id" | "line" | "before" | "after" | "label">;
type Context = { file: string; source: string; ast: ts.SourceFile; candidates: Candidate[] };
type Collector = (node: ts.Node, fn: string, context: Context) => void;

const operators: Record<string, [MutantKind, string]> = {
  "<": ["boundary", "<="], "<=": ["boundary", "<"], ">": ["boundary", ">="], ">=": ["boundary", ">"],
  "===": ["comparison", "!=="], "!==": ["comparison", "==="], "==": ["comparison", "!="], "!=": ["comparison", "=="],
  "+": ["arithmetic", "-"], "-": ["arithmetic", "+"], "*": ["arithmetic", "/"], "/": ["arithmetic", "*"],
  "%": ["arithmetic", "*"], "+=": ["arithmetic", "-="], "-=": ["arithmetic", "+="],
  "*=": ["arithmetic", "/="], "/=": ["arithmetic", "*="], "&&": ["logic", "||"],
  "||": ["logic", "&&"], "??": ["logic", "&&"],
};
function add(
  context: Context, node: ts.Node, kind: MutantKind, replacement: string,
  fn: string, original = node.getText(context.ast), startOverride?: number,
): void {
  const start = startOverride ?? node.getStart(context.ast);
  context.candidates.push({
    file: context.file, kind, functionName: fn, start,
    end: start + original.length, original, replacement,
  });
}
function functionName(node: ts.Node, ast: ts.SourceFile): string {
  for (let current: ts.Node | undefined = node; current; current = current.parent) {
    if (!ts.isFunctionLike(current)) continue;
    if (current.name) return current.name.getText(ast);
    if (ts.isVariableDeclaration(current.parent)) return current.parent.name.getText(ast);
  }
  return "module";
}
function hasForbiddenAncestor(node: ts.Node): boolean {
  for (let current: ts.Node | undefined = node.parent; current; current = current.parent) {
    if (ts.isTypeNode(current) || ts.isInterfaceDeclaration(current) || ts.isTypeAliasDeclaration(current) ||
      ts.isEnumDeclaration(current) || ts.isEnumMember(current)) return true;
    if (ts.isComputedPropertyName(current)) return true;
    if (ts.isPropertyAssignment(current) && current.name === node) return true;
    if (ts.isCallExpression(current) && current.expression.getText().startsWith("console.")) return true;
  }
  return false;
}
function stringLike(node: ts.Node): boolean {
  if (ts.isStringLiteral(node) || ts.isTemplateLiteral(node)) return true;
  return ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken &&
    (stringLike(node.left) || stringLike(node.right));
}
function operatorCollector(node: ts.Node, fn: string, context: Context): void {
  if (!ts.isBinaryExpression(node)) return;
  const text = node.operatorToken.getText(context.ast);
  const mutation = operators[text];
  if (!mutation || (text === "+" && (stringLike(node.left) || stringLike(node.right)))) return;
  add(context, node.operatorToken, mutation[0], mutation[1], fn);
}
function updateCollector(node: ts.Node, fn: string, context: Context): void {
  if (!ts.isPrefixUnaryExpression(node) && !ts.isPostfixUnaryExpression(node)) return;
  const text = node.operator === ts.SyntaxKind.PlusPlusToken ? "++" : "--";
  if (node.operator !== ts.SyntaxKind.PlusPlusToken && node.operator !== ts.SyntaxKind.MinusMinusToken) return;
  const start = ts.isPostfixUnaryExpression(node) ? node.operand.end : node.getStart(context.ast);
  add(context, node, "arithmetic", text === "++" ? "--" : "++", fn, text, start);
}
function numberReplacement(value: number): string {
  if (value === 0) return "1";
  if (value === 1) return "0";
  return String(value + 1);
}
function literalCollector(node: ts.Node, fn: string, context: Context): void {
  if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword) {
    add(context, node, "boolean", node.kind === ts.SyntaxKind.TrueKeyword ? "false" : "true", fn);
  }
  if (!ts.isNumericLiteral(node)) return;
  const text = node.getText(context.ast);
  if (!/^\d+(?:\.\d+)?$/.test(text)) return;
  const value = Number(text);
  const replacement = numberReplacement(value);
  add(context, node, "number", replacement, fn);
}
function negationCollector(node: ts.Node, fn: string, context: Context): void {
  if (!ts.isPrefixUnaryExpression(node) || node.operator !== ts.SyntaxKind.ExclamationToken) return;
  if (ts.isPrefixUnaryExpression(node.operand) && node.operand.operator === ts.SyntaxKind.ExclamationToken) return;
  add(context, node, "negation", "", fn, "!");
}
function returnCollector(node: ts.Node, fn: string, context: Context): void {
  if (!ts.isReturnStatement(node) || !node.expression) return;
  const value = node.expression.getText(context.ast);
  if (value === "undefined" || value === "null") return;
  add(context, node, "return", "return undefined", fn, context.source.slice(node.getStart(context.ast), node.end));
}
function statementCollector(node: ts.Node, fn: string, context: Context): void {
  if (!ts.isExpressionStatement(node) || !ts.isCallExpression(node.expression)) return;
  const original = context.source.slice(node.getStart(context.ast), node.end).replace(/;?$/, "");
  add(context, node, "statement", ";", fn, original);
}
const collectors: Collector[] = [
  operatorCollector, updateCollector, literalCollector,
  negationCollector, returnCollector, statementCollector,
];
function scriptKind(file: string): ts.ScriptKind {
  const extension = file.split(".").at(-1)?.toLowerCase();
  const kinds: Record<string, ts.ScriptKind> = {
    js: ts.ScriptKind.JS, mjs: ts.ScriptKind.JS, cjs: ts.ScriptKind.JS, jsx: ts.ScriptKind.JSX,
    ts: ts.ScriptKind.TS, mts: ts.ScriptKind.TS, cts: ts.ScriptKind.TS, tsx: ts.ScriptKind.TSX,
  };
  return kinds[extension ?? "ts"] ?? ts.ScriptKind.TS;
}
function disabledRegions(source: string): Array<[number, number]> {
  const regions: Array<[number, number]> = [];
  const pattern = /\/\/ catburglar:(off|on)/g;
  let start: number | undefined;
  for (const match of source.matchAll(pattern)) {
    if (match[1] === "off" && start === undefined) start = match.index;
    if (match[1] === "on" && start !== undefined) {
      regions.push([start, match.index]);
      start = undefined;
    }
  }
  if (start !== undefined) regions.push([start, source.length]);
  return regions;
}
function skippedStatements(ast: ts.SourceFile): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  function visit(node: ts.Node): void {
    if (ts.isStatement(node)) {
      const comments = ts.getLeadingCommentRanges(ast.text, node.getFullStart()) ?? [];
      if (comments.some((range) => ast.text.slice(range.pos, range.end).includes("catburglar:skip"))) {
        spans.push([node.getStart(ast), node.end]);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  return spans;
}
function isSuppressed(
  start: number,
  end: number,
  regions: Array<[number, number]>,
  skips: Array<[number, number]>,
): boolean {
  return regions.some(([from, to]) => start >= from && start < to) ||
    skips.some(([from, to]) => start >= from && end <= to);
}
function label(kind: MutantKind, original: string, replacement: string): string {
  if (kind === "return") return "returned nothing";
  if (kind === "statement") return "the call was removed";
  if (kind === "negation") return 'the "!" was removed';
  return `"${original}" became "${replacement}"`;
}
function makeMutant(item: Candidate, occurrence: number, source: string, ast: ts.SourceFile): Mutant {
  const identity = `${item.file}\0${item.kind}\0${item.functionName}\0${item.original}\0${item.replacement}\0${occurrence}`;
  const id = createHash("sha256").update(identity).digest("hex").slice(0, 10);
  const lineStart = source.lastIndexOf("\n", item.start - 1) + 1;
  const lineEnd = source.indexOf("\n", item.start);
  const before = source.slice(lineStart, lineEnd < 0 ? source.length : lineEnd).trim();
  const updated = source.slice(0, item.start) + item.replacement + source.slice(item.end);
  const updatedEnd = updated.indexOf("\n", lineStart);
  const after = updated.slice(lineStart, updatedEnd < 0 ? updated.length : updatedEnd).trim();
  return { ...item, id, line: ast.getLineAndCharacterOfPosition(item.start).line + 1,
    label: label(item.kind, item.original, item.replacement), before, after };
}
export function listMutants(file: string, source: string): Mutant[] {
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, scriptKind(file));
  const context: Context = { file, source, ast, candidates: [] };
  function visit(node: ts.Node, fn: string): void {
    const currentFunction = ts.isFunctionLike(node) ? functionName(node, ast) : fn;
    if (!hasForbiddenAncestor(node)) {
      for (const collect of collectors) collect(node, fn, context);
    }
    ts.forEachChild(node, (child) => visit(child, currentFunction));
  }
  visit(ast, "module");
  const regions = disabledRegions(source);
  const skips = skippedStatements(ast);
  const eligible = context.candidates.filter((item) =>
    !isSuppressed(item.start, item.end, regions, skips),
  );
  const counts = new Map<string, number>();
  const mutants = eligible.map((item) => {
    const key = `${item.kind}\0${item.functionName}\0${item.original}\0${item.replacement}`;
    const occurrence = counts.get(key) ?? 0;
    counts.set(key, occurrence + 1);
    return makeMutant(item, occurrence, source, ast);
  });
  return mutants.sort((left, right) => left.start - right.start || left.kind.localeCompare(right.kind));
}
export function applyMutant(source: string, mutant: Mutant): string {
  if (source.slice(mutant.start, mutant.end) !== mutant.original) {
    throw new Error("Source drifted since mutant was listed");
  }
  return source.slice(0, mutant.start) + mutant.replacement + source.slice(mutant.end);
}
