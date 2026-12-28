import { Decimal, DecimalError } from "./decimal";
import type {
  CalculationWarning,
  FormulaStepDefinition,
  FormulaValidationIssue,
  FormulaValidationResult,
  FormulaValueUnit,
  PricingFormulaDefinition,
} from "./types";

/**
 * Limites rígidos de segurança contra DoS e expressões abusivas.
 */
export const FORMULA_SECURITY_LIMITS = {
  MAX_EXPRESSION_LENGTH: 2000,
  MAX_AST_DEPTH: 32,
  MAX_AST_NODES: 250,
  MAX_STEPS_COUNT: 40,
  MAX_EVALUATION_TIME_MS: 25,
  MAX_SOLVER_ITERATIONS: 80,
  MAX_SOLVER_TIME_MS: 60,
  SOLVER_MIN_PRICE_RS: "0.01",
  SOLVER_MAX_PRICE_RS: "10000000.00",
} as const;

const FORBIDDEN_IDENTIFIERS = new Set([
  "eval",
  "function",
  "constructor",
  "__proto__",
  "prototype",
  "globalthis",
  "window",
  "global",
  "process",
  "require",
  "import",
  "module",
  "exports",
  "fetch",
  "xmlhttprequest",
  "websocket",
  "deno",
  "bun",
  "reflect",
  "proxy",
]);

/**
 * Catálogo oficial de variáveis base permitidas nas fórmulas (whitelist estrita).
 */
export const STANDARD_FORMULA_VARIABLES: ReadonlyMap<string, FormulaValueUnit> = new Map<
  string,
  FormulaValueUnit
>([
  // Monetárias (R$)
  ["custo", "BRL"],
  ["preco", "BRL"],
  ["taxa_fixa_rs", "BRL"],
  ["taxa_fixa", "BRL"],
  ["frete_vendedor", "BRL"],
  ["frete", "BRL"],
  ["retorno_marketplace_rs", "BRL"],
  ["retorno", "BRL"],

  // Alíquotas e percentuais em razão 0..1
  ["ipi_entrada", "RATIO"],
  ["ipi_saida", "RATIO"],
  ["taxa_marketplace", "RATIO"],
  ["pis_cofins", "RATIO"],
  ["pis_cofins_entrada", "RATIO"],
  ["pis_cofins_venda", "RATIO"],
  ["icms_entrada", "RATIO"],
  ["icms_venda", "RATIO"],
  ["icms", "RATIO"],
  ["credito_presumido", "RATIO"],
  ["difal_media", "RATIO"],
]);

const CANONICAL_FUNC_MAP: ReadonlyMap<string, "min" | "max" | "round" | "abs" | "if"> = new Map([
  ["min", "min"],
  ["minimo", "min"],
  ["mínimo", "min"],
  ["max", "max"],
  ["maximo", "max"],
  ["máximo", "max"],
  ["round", "round"],
  ["arredondar", "round"],
  ["abs", "abs"],
  ["if", "if"],
  ["se", "if"],
]);

type TokenType =
  | "NUMBER"
  | "IDENT"
  | "PLUS"
  | "MINUS"
  | "STAR"
  | "SLASH"
  | "LPAREN"
  | "RPAREN"
  | "COMMA"
  | "CMP"
  | "EOF";

interface Token {
  type: TokenType;
  value: string;
  pos: number;
}

export type ComparisonOp = ">" | ">=" | "<" | "<=" | "==" | "!=";

export type AstNode =
  | { kind: "number"; raw: string; value: Decimal }
  | { kind: "variable"; name: string }
  | { kind: "unary"; op: "+" | "-"; operand: AstNode }
  | { kind: "binary"; op: "+" | "-" | "*" | "/"; left: AstNode; right: AstNode }
  | { kind: "comparison"; op: ComparisonOp; left: AstNode; right: AstNode }
  | {
      kind: "call";
      fn: "min" | "max" | "round" | "abs" | "if";
      rawName: string;
      args: AstNode[];
    };

export class FormulaAstError extends Error {
  public readonly code: FormulaValidationIssue["code"];

  constructor(code: FormulaValidationIssue["code"], message: string) {
    super(message);
    this.name = "FormulaAstError";
    this.code = code;
  }
}

function isIdentStart(ch: string): boolean {
  return /[a-zA-Z_À-ÿ]/.test(ch);
}

function isIdentPart(ch: string): boolean {
  return /[a-zA-Z0-9_À-ÿ]/.test(ch);
}

export function tokenizeFormula(source: string): Token[] {
  if (!source || source.trim().length === 0) {
    throw new FormulaAstError("EMPTY_EXPRESSION", "A expressão da fórmula está vazia.");
  }
  if (source.length > FORMULA_SECURITY_LIMITS.MAX_EXPRESSION_LENGTH) {
    throw new FormulaAstError(
      "EXPRESSION_TOO_LONG",
      `A expressão excede o limite de ${FORMULA_SECURITY_LIMITS.MAX_EXPRESSION_LENGTH} caracteres.`
    );
  }

  const tokens: Token[] = [];
  let i = 0;

  while (i < source.length) {
    const ch = source[i];

    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    if (/[0-9]/.test(ch) || (ch === "." && i + 1 < source.length && /[0-9]/.test(source[i + 1]))) {
      const start = i;
      let dotCount = 0;
      while (i < source.length && (/[0-9]/.test(source[i]) || source[i] === ".")) {
        if (source[i] === ".") dotCount++;
        if (dotCount > 1) {
          throw new FormulaAstError(
            "SYNTAX_ERROR",
            `Número malformado na posição ${start + 1}: "${source.slice(start, i + 1)}".`
          );
        }
        i++;
      }
      tokens.push({ type: "NUMBER", value: source.slice(start, i), pos: start });
      continue;
    }

    if (isIdentStart(ch)) {
      const start = i;
      while (i < source.length && isIdentPart(source[i])) {
        i++;
      }
      const rawIdent = source.slice(start, i);
      if (FORBIDDEN_IDENTIFIERS.has(rawIdent.toLowerCase())) {
        throw new FormulaAstError(
          "FORBIDDEN_IDENTIFIER",
          `Identificador proibido por segurança: "${rawIdent}".`
        );
      }
      tokens.push({ type: "IDENT", value: rawIdent, pos: start });
      continue;
    }

    const twoChar = source.slice(i, i + 2);
    if (twoChar === ">=" || twoChar === "<=" || twoChar === "==" || twoChar === "!=") {
      tokens.push({ type: "CMP", value: twoChar, pos: i });
      i += 2;
      continue;
    }
    if (ch === ">" || ch === "<") {
      tokens.push({ type: "CMP", value: ch, pos: i });
      i++;
      continue;
    }
    if (ch === "=") {
      throw new FormulaAstError(
        "SYNTAX_ERROR",
        `Caractere "=" isolado na posição ${i + 1}. Para comparação use "==".`
      );
    }

    switch (ch) {
      case "+":
        tokens.push({ type: "PLUS", value: "+", pos: i++ });
        break;
      case "-":
        tokens.push({ type: "MINUS", value: "-", pos: i++ });
        break;
      case "*":
        tokens.push({ type: "STAR", value: "*", pos: i++ });
        break;
      case "/":
        tokens.push({ type: "SLASH", value: "/", pos: i++ });
        break;
      case "(":
        tokens.push({ type: "LPAREN", value: "(", pos: i++ });
        break;
      case ")":
        tokens.push({ type: "RPAREN", value: ")", pos: i++ });
        break;
      case ",":
      case ";":
        tokens.push({ type: "COMMA", value: ",", pos: i++ });
        break;
      default:
        throw new FormulaAstError(
          "SYNTAX_ERROR",
          `Caractere inválido "${ch}" na posição ${i + 1}.`
        );
    }
  }

  tokens.push({ type: "EOF", value: "", pos: source.length });
  return tokens;
}

class RecursiveAstParser {
  private readonly tokens: Token[];
  private cursor = 0;
  public nodeCount = 0;
  public maxDepthSeen = 0;

  constructor(tokens: Token[]) {
    this.tokens = tokens;
  }

  private peek(): Token {
    return this.tokens[this.cursor];
  }

  private consume(): Token {
    return this.tokens[this.cursor++];
  }

  private expect(type: TokenType, contextMsg: string): Token {
    const tok = this.peek();
    if (tok.type !== type) {
      throw new FormulaAstError(
        "SYNTAX_ERROR",
        `${contextMsg} (encontrado "${tok.value || "fim da expressão"}" na posição ${tok.pos + 1}).`
      );
    }
    return this.consume();
  }

  private registerNode(depth: number): void {
    this.nodeCount += 1;
    if (depth > this.maxDepthSeen) {
      this.maxDepthSeen = depth;
    }
    if (depth > FORMULA_SECURITY_LIMITS.MAX_AST_DEPTH) {
      throw new FormulaAstError(
        "AST_TOO_DEEP",
        `A fórmula excede a profundidade máxima de ${FORMULA_SECURITY_LIMITS.MAX_AST_DEPTH} níveis.`
      );
    }
    if (this.nodeCount > FORMULA_SECURITY_LIMITS.MAX_AST_NODES) {
      throw new FormulaAstError(
        "AST_TOO_MANY_NODES",
        `A fórmula excede o limite máximo de ${FORMULA_SECURITY_LIMITS.MAX_AST_NODES} operações.`
      );
    }
  }

  public parseRoot(): AstNode {
    const expr = this.parseAdditive(1);
    const trailing = this.peek();
    if (trailing.type !== "EOF") {
      if (trailing.type === "CMP") {
        throw new FormulaAstError(
          "SYNTAX_ERROR",
          `Operador de comparação "${trailing.value}" só é permitido na condição de if(condição, valor1, valor2).`
        );
      }
      throw new FormulaAstError(
        "SYNTAX_ERROR",
        `Token inesperado "${trailing.value}" na posição ${trailing.pos + 1}.`
      );
    }
    return expr;
  }

  private parseCondition(depth: number): AstNode {
    const left = this.parseAdditive(depth + 1);
    const opTok = this.peek();
    if (opTok.type !== "CMP") {
      throw new FormulaAstError(
        "SYNTAX_ERROR",
        `O 1º argumento de if() deve ser uma comparação (>, >=, <, <=, ==, !=) na posição ${opTok.pos + 1}.`
      );
    }
    this.consume();
    const right = this.parseAdditive(depth + 1);
    this.registerNode(depth);
    return {
      kind: "comparison",
      op: opTok.value as ComparisonOp,
      left,
      right,
    };
  }

  private parseAdditive(depth: number): AstNode {
    let node = this.parseMultiplicative(depth + 1);
    while (this.peek().type === "PLUS" || this.peek().type === "MINUS") {
      const op = this.consume().value as "+" | "-";
      const right = this.parseMultiplicative(depth + 1);
      this.registerNode(depth);
      node = { kind: "binary", op, left: node, right };
    }
    return node;
  }

  private parseMultiplicative(depth: number): AstNode {
    let node = this.parseUnary(depth + 1);
    while (this.peek().type === "STAR" || this.peek().type === "SLASH") {
      const op = this.consume().value as "*" | "/";
      const right = this.parseUnary(depth + 1);
      this.registerNode(depth);
      node = { kind: "binary", op, left: node, right };
    }
    return node;
  }

  private parseUnary(depth: number): AstNode {
    if (this.peek().type === "PLUS" || this.peek().type === "MINUS") {
      const op = this.consume().value as "+" | "-";
      const operand = this.parseUnary(depth + 1);
      this.registerNode(depth);
      return { kind: "unary", op, operand };
    }
    return this.parsePrimary(depth + 1);
  }

  private parsePrimary(depth: number): AstNode {
    const tok = this.peek();

    if (tok.type === "NUMBER") {
      this.consume();
      this.registerNode(depth);
      return {
        kind: "number",
        raw: tok.value,
        value: Decimal.from(tok.value),
      };
    }

    if (tok.type === "LPAREN") {
      this.consume();
      const inner = this.parseAdditive(depth + 1);
      this.expect("RPAREN", 'Parêntese de fechamento ")" esperado');
      return inner;
    }

    if (tok.type === "IDENT") {
      this.consume();
      const normalizedIdent = tok.value.toLowerCase();

      if (this.peek().type === "LPAREN") {
        this.consume(); // '('
        const canonicalFn = CANONICAL_FUNC_MAP.get(normalizedIdent);
        if (!canonicalFn) {
          throw new FormulaAstError(
            "UNKNOWN_FUNCTION",
            `Função "${tok.value}" não permitida. Funções seguras disponíveis: min, max, round, abs, if.`
          );
        }

        const args: AstNode[] = [];
        if (this.peek().type !== "RPAREN") {
          if (canonicalFn === "if") {
            args.push(this.parseCondition(depth + 1));
            this.expect("COMMA", "Função if() requer 3 argumentos separados por vírgula");
            args.push(this.parseAdditive(depth + 1));
            this.expect("COMMA", "Função if() requer o 3º argumento (valor senão)");
            args.push(this.parseAdditive(depth + 1));
          } else {
            args.push(this.parseAdditive(depth + 1));
            while (this.peek().type === "COMMA") {
              this.consume();
              args.push(this.parseAdditive(depth + 1));
            }
          }
        }
        this.expect("RPAREN", `Parêntese ")" esperado ao fechar ${tok.value}()`);

        validateFunctionArity(canonicalFn, tok.value, args.length);
        this.registerNode(depth);
        return {
          kind: "call",
          fn: canonicalFn,
          rawName: tok.value,
          args,
        };
      }

      this.registerNode(depth);
      return {
        kind: "variable",
        name: normalizedIdent,
      };
    }

    throw new FormulaAstError(
      "SYNTAX_ERROR",
      `Expressão inesperada próxima a "${tok.value || "fim"}" na posição ${tok.pos + 1}.`
    );
  }
}

function validateFunctionArity(
  fn: "min" | "max" | "round" | "abs" | "if",
  rawName: string,
  argCount: number
): void {
  if ((fn === "min" || fn === "max") && (argCount < 2 || argCount > 8)) {
    throw new FormulaAstError(
      "INVALID_FUNCTION_ARITY",
      `Função ${rawName}() exige entre 2 e 8 argumentos (recebeu ${argCount}).`
    );
  }
  if (fn === "round" && (argCount < 1 || argCount > 2)) {
    throw new FormulaAstError(
      "INVALID_FUNCTION_ARITY",
      `Função ${rawName}() exige 1 ou 2 argumentos (recebeu ${argCount}).`
    );
  }
  if (fn === "abs" && argCount !== 1) {
    throw new FormulaAstError(
      "INVALID_FUNCTION_ARITY",
      `Função ${rawName}() exige exatamente 1 argumento (recebeu ${argCount}).`
    );
  }
  if (fn === "if" && argCount !== 3) {
    throw new FormulaAstError(
      "INVALID_FUNCTION_ARITY",
      `Função ${rawName}() exige exatamente 3 argumentos: if(condição, se_verdadeiro, se_falso).`
    );
  }
}

export function parseFormulaAst(expression: string): AstNode {
  const tokens = tokenizeFormula(expression);
  const parser = new RecursiveAstParser(tokens);
  return parser.parseRoot();
}

export function collectAstVariables(node: AstNode, acc = new Set<string>()): Set<string> {
  switch (node.kind) {
    case "number":
      return acc;
    case "variable":
      acc.add(node.name);
      return acc;
    case "unary":
      return collectAstVariables(node.operand, acc);
    case "binary":
    case "comparison":
      collectAstVariables(node.left, acc);
      collectAstVariables(node.right, acc);
      return acc;
    case "call":
      for (const arg of node.args) {
        collectAstVariables(arg, acc);
      }
      return acc;
  }
}

function tryEvaluateConstant(node: AstNode): Decimal | null {
  switch (node.kind) {
    case "number":
      return node.value;
    case "unary": {
      const inner = tryEvaluateConstant(node.operand);
      if (!inner) return null;
      return node.op === "-" ? inner.neg() : inner;
    }
    case "binary": {
      const l = tryEvaluateConstant(node.left);
      const r = tryEvaluateConstant(node.right);
      if (!l || !r) return null;
      if (node.op === "+") return l.add(r);
      if (node.op === "-") return l.sub(r);
      if (node.op === "*") return l.mul(r);
      if (node.op === "/") return r.isZero() ? null : l.div(r);
      return null;
    }
    default:
      return null;
  }
}

function isLiteralZero(node: AstNode): boolean {
  const c = tryEvaluateConstant(node);
  return c !== null && c.isZero();
}

interface StaticAnalysisContext {
  stepId: string;
  variableUnits: ReadonlyMap<string, FormulaValueUnit>;
  issues: FormulaValidationIssue[];
  guardedPositiveVars: ReadonlySet<string>;
}

function analyzeNodeUnitsAndSafety(
  node: AstNode,
  ctx: StaticAnalysisContext
): FormulaValueUnit {
  switch (node.kind) {
    case "number":
      return "SCALAR";

    case "variable": {
      const unit = ctx.variableUnits.get(node.name);
      if (!unit) {
        ctx.issues.push({
          code: "UNKNOWN_VARIABLE",
          severity: "error",
          stepId: ctx.stepId,
          message: `Variável desconhecida "${node.name}" no passo "${ctx.stepId}".`,
        });
        return "SCALAR";
      }
      return unit;
    }

    case "unary":
      return analyzeNodeUnitsAndSafety(node.operand, ctx);

    case "comparison": {
      const lUnit = analyzeNodeUnitsAndSafety(node.left, ctx);
      const rUnit = analyzeNodeUnitsAndSafety(node.right, ctx);

      // Literais numéricos (`SCALAR`) adotam a unidade do outro operando; bloqueia `BRL` comparado diretamente com `RATIO`
      if (lUnit !== rUnit && lUnit !== "SCALAR" && rUnit !== "SCALAR") {
        ctx.issues.push({
          code: "UNIT_MISMATCH",
          severity: "error",
          stepId: ctx.stepId,
          message: `Comparação incompatível entre unidades (${lUnit} ${node.op} ${rUnit}) no passo "${ctx.stepId}".`,
        });
      }
      return "SCALAR";
    }

    case "binary": {
      const lUnit = analyzeNodeUnitsAndSafety(node.left, ctx);
      const rUnit = analyzeNodeUnitsAndSafety(node.right, ctx);
      const rightZero = isLiteralZero(node.right);

      if (node.op === "+" || node.op === "-") {
        if (lUnit === rUnit) return lUnit;
        // Literais numéricos puros (`SCALAR`, ex.: `1 - ipi_saida` ou `custo + 5.00`) adotam a unidade do operando tipado;
        // já `BRL ± RATIO` (ex.: `custo + ipi_entrada`) continua estritamente bloqueado!
        if (lUnit === "SCALAR") return rUnit;
        if (rUnit === "SCALAR") return lUnit;

        ctx.issues.push({
          code: "UNIT_MISMATCH",
          severity: "error",
          stepId: ctx.stepId,
          message: `Operação "${node.op}" entre unidades incoerentes (${lUnit} e ${rUnit}) no passo "${ctx.stepId}" (ex.: somar R$ diretamente com %).`,
        });
        return "BRL";
      }

      if (node.op === "*") {
        if (lUnit === "BRL" && rUnit === "BRL") {
          ctx.issues.push({
            code: "UNIT_MISMATCH",
            severity: "error",
            stepId: ctx.stepId,
            message: `Multiplicação direta entre dois valores em R$ (BRL * BRL) no passo "${ctx.stepId}".`,
          });
          return "BRL";
        }
        if (lUnit === "BRL" || rUnit === "BRL") return "BRL";
        if (lUnit === "RATIO" || rUnit === "RATIO") return "RATIO";
        return "SCALAR";
      }

      // Divisão (`/`)
      if (rightZero) {
        ctx.issues.push({
          code: "POTENTIAL_DIVISION_BY_ZERO",
          severity: "error",
          stepId: ctx.stepId,
          message: `Divisão constante por zero detectada no passo "${ctx.stepId}".`,
        });
      } else {
        const rightConst = tryEvaluateConstant(node.right);
        const isGuardedVar =
          node.right.kind === "variable" && ctx.guardedPositiveVars.has(node.right.name);
        const isMaxPositiveCall =
          node.right.kind === "call" &&
          node.right.fn === "max" &&
          node.right.args.some((a) => {
            const c = tryEvaluateConstant(a);
            return c !== null && c.gt(Decimal.ZERO);
          });

        if (rightConst === null && !isGuardedVar && !isMaxPositiveCall) {
          ctx.issues.push({
            code: "POTENTIAL_DIVISION_BY_ZERO",
            severity: "warning",
            stepId: ctx.stepId,
            message: `Divisão dinâmica no passo "${ctx.stepId}" sem guarda explícita (recomenda-se if(denominador > 0, ..., 0)).`,
          });
        }
      }

      if (lUnit === "BRL" && rUnit === "BRL") return "RATIO";
      if (lUnit === "BRL" && (rUnit === "RATIO" || rUnit === "SCALAR")) return "BRL";
      if (lUnit === "RATIO" && (rUnit === "RATIO" || rUnit === "SCALAR")) return "RATIO";
      if (lUnit === "SCALAR" && rUnit === "BRL") {
        ctx.issues.push({
          code: "UNIT_MISMATCH",
          severity: "error",
          stepId: ctx.stepId,
          message: `Divisão incoerente de escalar por valor em R$ (SCALAR / BRL) no passo "${ctx.stepId}".`,
        });
        return "SCALAR";
      }
      return lUnit === "SCALAR" && rUnit === "RATIO" ? "SCALAR" : "SCALAR";
    }

    case "call": {
      if (node.fn === "abs") {
        return analyzeNodeUnitsAndSafety(node.args[0], ctx);
      }
      if (node.fn === "round") {
        const valUnit = analyzeNodeUnitsAndSafety(node.args[0], ctx);
        if (node.args[1]) {
          const decUnit = analyzeNodeUnitsAndSafety(node.args[1], ctx);
          if (decUnit === "BRL") {
            ctx.issues.push({
              code: "UNIT_MISMATCH",
              severity: "error",
              stepId: ctx.stepId,
              message: `O 2º argumento de round() deve ser o número de casas decimais, não R$.`,
            });
          }
        }
        return valUnit;
      }
      if (node.fn === "min" || node.fn === "max") {
        const argUnits = node.args.map((a) => analyzeNodeUnitsAndSafety(a, ctx));
        const nonZeroUnits = argUnits.filter((u, idx) => !isLiteralZero(node.args[idx]));
        const first = nonZeroUnits[0] ?? argUnits[0] ?? "SCALAR";
        for (const u of nonZeroUnits) {
          if (
            u !== first &&
            !((u === "RATIO" && first === "SCALAR") || (u === "SCALAR" && first === "RATIO"))
          ) {
            ctx.issues.push({
              code: "UNIT_MISMATCH",
              severity: "error",
              stepId: ctx.stepId,
              message: `Função ${node.rawName}() mistura unidades incompatíveis (${first} e ${u}) no passo "${ctx.stepId}".`,
            });
          }
        }
        return first;
      }

      // `if(cond, thenBranch, elseBranch)`
      const condNode = node.args[0];
      analyzeNodeUnitsAndSafety(condNode, ctx);

      const thenGuards = new Set(ctx.guardedPositiveVars);
      const elseGuards = new Set(ctx.guardedPositiveVars);

      if (condNode.kind === "comparison") {
        if (
          (condNode.op === ">" || condNode.op === "!=") &&
          condNode.left.kind === "variable" &&
          isLiteralZero(condNode.right)
        ) {
          thenGuards.add(condNode.left.name);
        } else if (
          condNode.op === "==" &&
          condNode.left.kind === "variable" &&
          isLiteralZero(condNode.right)
        ) {
          elseGuards.add(condNode.left.name);
        }
      }

      const thenUnit = analyzeNodeUnitsAndSafety(node.args[1], {
        ...ctx,
        guardedPositiveVars: thenGuards,
      });
      const elseUnit = analyzeNodeUnitsAndSafety(node.args[2], {
        ...ctx,
        guardedPositiveVars: elseGuards,
      });

      const thenZero = isLiteralZero(node.args[1]);
      const elseZero = isLiteralZero(node.args[2]);
      if (thenZero) return elseUnit;
      if (elseZero) return thenUnit;

      if (
        thenUnit !== elseUnit &&
        !(
          (thenUnit === "RATIO" && elseUnit === "SCALAR") ||
          (thenUnit === "SCALAR" && elseUnit === "RATIO")
        )
      ) {
        ctx.issues.push({
          code: "UNIT_MISMATCH",
          severity: "error",
          stepId: ctx.stepId,
          message: `Os ramos de if() retornam unidades incompatíveis (${thenUnit} vs ${elseUnit}) no passo "${ctx.stepId}".`,
        });
      }
      return thenUnit;
    }
  }
}

/**
 * Valida integralmente uma definição de fórmula antes de salvar/publicar:
 * - Sintaxe, limites de segurança e whitelist de variáveis/funções
 * - Grafo acíclico (DAG) entre resultados intermediários nomeados (sem referência circular)
 * - Divisão por zero potencial e coerência dimensional (`BRL` × `RATIO`)
 * - Presença e unidades corretas dos 5 bindings obrigatórios de saída
 */
export function validateFormulaDefinition(
  formula: Pick<PricingFormulaDefinition, "steps" | "outputs" | "reversePriceExpression">,
  customParamUnits?: Record<string, FormulaValueUnit>
): FormulaValidationResult {
  const issues: FormulaValidationIssue[] = [];
  const baseUnits = new Map<string, FormulaValueUnit>(STANDARD_FORMULA_VARIABLES);

  if (customParamUnits) {
    for (const [rawKey, unit] of Object.entries(customParamUnits)) {
      const key = rawKey.trim().toLowerCase();
      if (FORBIDDEN_IDENTIFIERS.has(key)) {
        issues.push({
          code: "FORBIDDEN_IDENTIFIER",
          severity: "error",
          message: `Parâmetro customizado com nome proibido: "${rawKey}".`,
        });
      } else {
        baseUnits.set(key, unit);
      }
    }
  }

  if (formula.steps.length === 0) {
    issues.push({
      code: "EMPTY_EXPRESSION",
      severity: "error",
      message: "A fórmula precisa conter ao menos um passo de cálculo.",
    });
    return { valid: false, orderedStepIds: [], inferredUnits: {}, issues };
  }

  if (formula.steps.length > FORMULA_SECURITY_LIMITS.MAX_STEPS_COUNT) {
    issues.push({
      code: "AST_TOO_MANY_NODES",
      severity: "error",
      message: `A fórmula excede o limite de ${FORMULA_SECURITY_LIMITS.MAX_STEPS_COUNT} passos intermediários.`,
    });
  }

  const stepsById = new Map<string, FormulaStepDefinition>();
  const parsedByStepId = new Map<string, AstNode>();

  for (const step of formula.steps) {
    const normId = step.id.trim().toLowerCase();
    if (!normId || !/^[a-z_][a-z0-9_]*$/.test(normId)) {
      issues.push({
        code: "SYNTAX_ERROR",
        severity: "error",
        stepId: step.id,
        message: `Identificador de passo inválido: "${step.id}". Use apenas letras minúsculas, números e "_".`,
      });
      continue;
    }
    if (FORBIDDEN_IDENTIFIERS.has(normId)) {
      issues.push({
        code: "FORBIDDEN_IDENTIFIER",
        severity: "error",
        stepId: step.id,
        message: `Nome de passo proibido por segurança: "${step.id}".`,
      });
      continue;
    }
    if (baseUnits.has(normId)) {
      issues.push({
        code: "RESERVED_INPUT_SHADOWED",
        severity: "error",
        stepId: step.id,
        message: `O passo "${step.id}" conflita com uma variável de entrada reservada do catálogo.`,
      });
      continue;
    }
    if (stepsById.has(normId)) {
      issues.push({
        code: "DUPLICATE_STEP_ID",
        severity: "error",
        stepId: step.id,
        message: `Passo intermediário duplicado: "${step.id}".`,
      });
      continue;
    }

    stepsById.set(normId, { ...step, id: normId });

    try {
      parsedByStepId.set(normId, parseFormulaAst(step.expression));
    } catch (err) {
      if (err instanceof FormulaAstError) {
        issues.push({
          code: err.code,
          severity: "error",
          stepId: normId,
          message: err.message,
        });
      } else {
        issues.push({
          code: "SYNTAX_ERROR",
          severity: "error",
          stepId: normId,
          message: err instanceof Error ? err.message : "Erro de sintaxe na expressão.",
        });
      }
    }
  }

  // Ordenação topológica (DFS 3 cores) para detectar referências circulares entre passos
  const visitState = new Map<string, "visiting" | "visited">();
  const orderedStepIds: string[] = [];
  const depsByStep = new Map<string, string[]>();

  parsedByStepId.forEach((ast, stepId) => {
    const vars = Array.from(collectAstVariables(ast));
    depsByStep.set(
      stepId,
      vars.filter((v) => stepsById.has(v) || v === stepId)
    );
  });

  function dfs(stepId: string, stack: string[]): void {
    const state = visitState.get(stepId);
    if (state === "visited") return;
    if (state === "visiting") {
      const cycleStart = stack.indexOf(stepId);
      const cyclePath = [...stack.slice(cycleStart >= 0 ? cycleStart : 0), stepId].join(" -> ");
      issues.push({
        code: "CIRCULAR_DEPENDENCY",
        severity: "error",
        stepId,
        message: `Referência circular detectada entre resultados intermediários: ${cyclePath}.`,
      });
      return;
    }

    visitState.set(stepId, "visiting");
    stack.push(stepId);
    for (const dep of depsByStep.get(stepId) ?? []) {
      dfs(dep, stack);
    }
    stack.pop();
    visitState.set(stepId, "visited");
    orderedStepIds.push(stepId);
  }

  Array.from(stepsById.keys()).forEach((stepId) => {
    if (!visitState.has(stepId)) {
      dfs(stepId, []);
    }
  });

  // Análise de variáveis conhecidas, unidades e divisão por zero na ordem topológica
  const allKnownUnits = new Map<string, FormulaValueUnit>(baseUnits);
  // Pré-registra unidades declaradas para não gerar falso erro cascata, validando coerência em seguida
  stepsById.forEach((s, id) => {
    allKnownUnits.set(id, s.unit);
  });

  const inferredUnits: Record<string, FormulaValueUnit> = {};

  for (const stepId of orderedStepIds) {
    const ast = parsedByStepId.get(stepId);
    const stepDef = stepsById.get(stepId);
    if (!ast || !stepDef) continue;

    const inferred = analyzeNodeUnitsAndSafety(ast, {
      stepId,
      variableUnits: allKnownUnits,
      issues,
      guardedPositiveVars: new Set(),
    });
    inferredUnits[stepId] = inferred;

    const astIsZero = isLiteralZero(ast);
    if (
      !astIsZero &&
      inferred !== stepDef.unit &&
      !(inferred === "SCALAR" && stepDef.unit === "RATIO") &&
      !(inferred === "RATIO" && stepDef.unit === "SCALAR")
    ) {
      issues.push({
        code: "UNIT_MISMATCH",
        severity: "error",
        stepId,
        message: `O passo "${stepId}" foi declarado como ${stepDef.unit}, mas sua expressão resulta em ${inferred}.`,
      });
    } else {
      allKnownUnits.set(stepId, stepDef.unit);
    }
  }

  // Valida bindings obrigatórios de saída
  const requiredBindings: Array<{
    key: keyof PricingFormulaDefinition["outputs"];
    expectedUnit: FormulaValueUnit;
  }> = [
    { key: "custo_base", expectedUnit: "BRL" },
    { key: "imposto_venda", expectedUnit: "BRL" },
    { key: "receita_liquida", expectedUnit: "BRL" },
    { key: "margem_rs", expectedUnit: "BRL" },
    { key: "margem_pct", expectedUnit: "RATIO" },
  ];

  for (const req of requiredBindings) {
    const targetRef = (formula.outputs[req.key] || "").trim().toLowerCase();
    const targetUnit = allKnownUnits.get(targetRef);
    if (!targetRef || !targetUnit) {
      issues.push({
        code: "MISSING_OUTPUT_BINDING",
        severity: "error",
        message: `Saída obrigatória "${req.key}" aponta para variável/passo inexistente: "${formula.outputs[req.key] || ""}".`,
      });
    } else if (targetUnit !== req.expectedUnit) {
      issues.push({
        code: "UNIT_MISMATCH",
        severity: "error",
        stepId: targetRef,
        message: `Saída obrigatória "${req.key}" exige unidade ${req.expectedUnit}, mas "${targetRef}" possui unidade ${targetUnit}.`,
      });
    }
  }

  // Valida expressão reversa opcional, se fornecida
  if (formula.reversePriceExpression && formula.reversePriceExpression.trim().length > 0) {
    try {
      const revAst = parseFormulaAst(formula.reversePriceExpression);
      const revUnits = new Map<string, FormulaValueUnit>(allKnownUnits);
      revUnits.set("margem_desejada", "RATIO");
      const revInferred = analyzeNodeUnitsAndSafety(revAst, {
        stepId: "reverse_price",
        variableUnits: revUnits,
        issues,
        guardedPositiveVars: new Set(),
      });
      if (revInferred !== "BRL") {
        issues.push({
          code: "UNIT_MISMATCH",
          severity: "error",
          stepId: "reverse_price",
          message: `A fórmula reversa de preço deve resultar em R$ (BRL), mas resultou em ${revInferred}.`,
        });
      }
    } catch (err) {
      if (err instanceof FormulaAstError) {
        issues.push({
          code: err.code,
          severity: "error",
          stepId: "reverse_price",
          message: err.message,
        });
      }
    }
  }

  const hasError = issues.some((i) => i.severity === "error");
  return {
    valid: !hasError,
    orderedStepIds,
    inferredUnits,
    issues,
  };
}

function evaluateConditionNode(
  node: AstNode,
  env: ReadonlyMap<string, Decimal>,
  deadlineMs: number
): boolean {
  if (node.kind !== "comparison") {
    throw new FormulaAstError("SYNTAX_ERROR", "Condição inválida em if().");
  }
  const left = evaluateAstNode(node.left, env, deadlineMs);
  const right = evaluateAstNode(node.right, env, deadlineMs);
  const cmp = left.cmp(right);

  switch (node.op) {
    case ">":
      return cmp === 1;
    case ">=":
      return cmp >= 0;
    case "<":
      return cmp === -1;
    case "<=":
      return cmp <= 0;
    case "==":
      return cmp === 0;
    case "!=":
      return cmp !== 0;
  }
}

export function evaluateAstNode(
  node: AstNode,
  env: ReadonlyMap<string, Decimal>,
  deadlineMs = Date.now() + FORMULA_SECURITY_LIMITS.MAX_EVALUATION_TIME_MS
): Decimal {
  if (Date.now() > deadlineMs) {
    throw new Error("Tempo limite de avaliação da fórmula excedido.");
  }

  switch (node.kind) {
    case "number":
      return node.value;

    case "variable": {
      const val = env.get(node.name);
      if (val === undefined) {
        throw new FormulaAstError(
          "UNKNOWN_VARIABLE",
          `Variável "${node.name}" não encontrada no contexto de avaliação.`
        );
      }
      return val;
    }

    case "unary": {
      const inner = evaluateAstNode(node.operand, env, deadlineMs);
      return node.op === "-" ? inner.neg() : inner;
    }

    case "comparison":
      return evaluateConditionNode(node, env, deadlineMs) ? Decimal.ONE : Decimal.ZERO;

    case "binary": {
      const left = evaluateAstNode(node.left, env, deadlineMs);
      const right = evaluateAstNode(node.right, env, deadlineMs);
      switch (node.op) {
        case "+":
          return left.add(right);
        case "-":
          return left.sub(right);
        case "*":
          return left.mul(right);
        case "/":
          return left.div(right);
      }
    }

    case "call": {
      if (node.fn === "if") {
        // Short-circuit: avalia APENAS o ramo escolhido (protege contra divisão por zero no ramo descartado)
        const cond = evaluateConditionNode(node.args[0], env, deadlineMs);
        return cond
          ? evaluateAstNode(node.args[1], env, deadlineMs)
          : evaluateAstNode(node.args[2], env, deadlineMs);
      }

      if (node.fn === "abs") {
        return evaluateAstNode(node.args[0], env, deadlineMs).abs();
      }

      if (node.fn === "round") {
        const target = evaluateAstNode(node.args[0], env, deadlineMs);
        let decimals = 2;
        if (node.args[1]) {
          const decVal = evaluateAstNode(node.args[1], env, deadlineMs);
          const parsedDec = parseInt(decVal.toFixed(0, "TRUNC"), 10);
          decimals = Math.max(0, Math.min(8, Number.isFinite(parsedDec) ? parsedDec : 2));
        }
        return target.round(decimals, "HALF_UP");
      }

      // `min` ou `max`
      let current = evaluateAstNode(node.args[0], env, deadlineMs);
      for (let i = 1; i < node.args.length; i++) {
        const nextVal = evaluateAstNode(node.args[i], env, deadlineMs);
        current = node.fn === "min" ? Decimal.min(current, nextVal) : Decimal.max(current, nextVal);
      }
      return current;
    }
  }
}

export interface CompiledFormula {
  definition: PricingFormulaDefinition;
  orderedSteps: Array<{
    id: string;
    label: string;
    unit: FormulaValueUnit;
    ast: AstNode;
  }>;
  reverseAst: AstNode | null;
}

export function compileValidatedFormula(
  definition: PricingFormulaDefinition,
  customParamUnits?: Record<string, FormulaValueUnit>
): CompiledFormula {
  const validation = validateFormulaDefinition(definition, customParamUnits);
  if (!validation.valid) {
    const firstErr = validation.issues.find((i) => i.severity === "error");
    throw new FormulaAstError(
      firstErr?.code ?? "SYNTAX_ERROR",
      firstErr?.message ?? "Fórmula inválida."
    );
  }

  const stepMap = new Map(
    definition.steps.map((s) => [s.id.trim().toLowerCase(), s])
  );

  const orderedSteps = validation.orderedStepIds.map((id) => {
    const s = stepMap.get(id)!;
    return {
      id,
      label: s.label,
      unit: s.unit,
      ast: parseFormulaAst(s.expression),
    };
  });

  const reverseAst =
    definition.reversePriceExpression && definition.reversePriceExpression.trim().length > 0
      ? parseFormulaAst(definition.reversePriceExpression)
      : null;

  return {
    definition,
    orderedSteps,
    reverseAst,
  };
}

export interface EvaluatedCustomFormulaOutputs {
  stepValues: Map<string, Decimal>;
  custoBase: Decimal;
  impostoVenda: Decimal;
  receitaLiquida: Decimal;
  margemRs: Decimal;
  margemPctRatio: Decimal;
}

export function evaluateCompiledFormula(
  compiled: CompiledFormula,
  baseInputs: ReadonlyMap<string, Decimal>,
  deadlineMs = Date.now() + FORMULA_SECURITY_LIMITS.MAX_EVALUATION_TIME_MS
): EvaluatedCustomFormulaOutputs {
  const env = new Map<string, Decimal>(baseInputs);
  const stepValues = new Map<string, Decimal>();

  for (const step of compiled.orderedSteps) {
    const val = evaluateAstNode(step.ast, env, deadlineMs);
    env.set(step.id, val);
    stepValues.set(step.id, val);
  }

  const out = compiled.definition.outputs;
  const custoBase = env.get(out.custo_base.trim().toLowerCase()) ?? Decimal.ZERO;
  const impostoVenda = env.get(out.imposto_venda.trim().toLowerCase()) ?? Decimal.ZERO;
  const receitaLiquida = env.get(out.receita_liquida.trim().toLowerCase()) ?? Decimal.ZERO;
  const margemRs = env.get(out.margem_rs.trim().toLowerCase()) ?? Decimal.ZERO;
  const margemPctRatio = env.get(out.margem_pct.trim().toLowerCase()) ?? Decimal.ZERO;

  return {
    stepValues,
    custoBase,
    impostoVenda,
    receitaLiquida,
    margemRs,
    margemPctRatio,
  };
}

export type CustomReverseSolveOutcome =
  | {
      feasible: true;
      price: Decimal;
      method: "analytical" | "numerical_secant_bisection";
      warnings: CalculationWarning[];
    }
  | {
      feasible: false;
      reasonCode: "TARGET_MARGIN_GTE_100" | "SOLVER_NO_FEASIBLE_PRICE";
      message: string;
      warnings: CalculationWarning[];
    };

/**
 * Solver numérico seguro e determinístico em ponto fixo (`BigInt`) para fórmulas customizadas/editadas
 * no sentido `Margem Desejada → Preço`.
 *
 * Contrato explícito:
 * 1. Rejeita imediatamente `targetMarginRatio >= 1` (>= 100% da receita líquida).
 * 2. Se a fórmula possuir `reversePriceExpression` analítica, avalia-a primeiro e confere
 *    no sentido direto se `receita_liquida > 0` e `|margem_real - margem_desejada| <= 0,01 p.p.`.
 * 3. Caso contrário (qualquer fórmula editada pelo usuário na interface, inclusive com `if`, `min`, `max`),
 *    resolve `g(preco) = margem_rs(preco) - targetMarginRatio * receita_liquida(preco) = 0` com `receita_liquida(preco) > 0`
 *    no domínio `[R$ 0,01 .. R$ 10.000.000,00]`, limitado a 80 iterações e 60ms.
 * 4. Detecta e sinaliza explicitamente fórmulas não-monotônicas (`CUSTOM_FORMULA_NON_MONOTONIC`) e
 *    saltos descontínuos por condicionais `if()` (`CUSTOM_FORMULA_PIECEWISE_DISCONTINUITY`).
 */
export function solveCustomFormulaReversePrice(
  compiled: CompiledFormula,
  baseInputsWithoutPrice: ReadonlyMap<string, Decimal>,
  targetMarginRatio: Decimal
): CustomReverseSolveOutcome {
  const warnings: CalculationWarning[] = [];

  if (targetMarginRatio.gte(Decimal.ONE)) {
    return {
      feasible: false,
      reasonCode: "TARGET_MARGIN_GTE_100",
      message:
        "Margem desejada igual ou superior a 100% da receita líquida é matematicamente impossível para custo positivo.",
      warnings,
    };
  }

  const solverDeadline = Date.now() + FORMULA_SECURITY_LIMITS.MAX_SOLVER_TIME_MS;
  const minPrice = Decimal.from(FORMULA_SECURITY_LIMITS.SOLVER_MIN_PRICE_RS);
  const maxPrice = Decimal.from(FORMULA_SECURITY_LIMITS.SOLVER_MAX_PRICE_RS);
  const ratioTolerance = Decimal.from("0.0001"); // 0.01 p.p.

  const evalAtPrice = (price: Decimal): EvaluatedCustomFormulaOutputs | null => {
    try {
      const env = new Map<string, Decimal>(baseInputsWithoutPrice);
      env.set("preco", price);
      return evaluateCompiledFormula(compiled, env, solverDeadline);
    } catch (err) {
      if (err instanceof DecimalError && err.code === "DIVISION_BY_ZERO") {
        return null;
      }
      throw err;
    }
  };

  // Residual `g(p) = margem_rs(p) - target * receita_liquida(p)` (em R$)
  const residualAt = (
    out: EvaluatedCustomFormulaOutputs
  ): Decimal => out.margemRs.sub(targetMarginRatio.mul(out.receitaLiquida));

  // 1. Tenta expressão reversa analítica opcional (validada pelo sentido direto)
  if (compiled.reverseAst) {
    try {
      const prelimAtOne = evalAtPrice(Decimal.ONE);
      const revEnv = new Map<string, Decimal>(baseInputsWithoutPrice);
      if (prelimAtOne) {
        prelimAtOne.stepValues.forEach((v, k) => revEnv.set(k, v));
      }
      revEnv.set("margem_desejada", targetMarginRatio);
      const candidate = evaluateAstNode(compiled.reverseAst, revEnv, solverDeadline);
      if (candidate.gte(minPrice) && candidate.lte(maxPrice)) {
        const check = evalAtPrice(candidate);
        if (check && check.receitaLiquida.gt(Decimal.ZERO)) {
          const actualRatio = check.margemRs.div(check.receitaLiquida);
          if (actualRatio.sub(targetMarginRatio).abs().lte(ratioTolerance)) {
            return {
              feasible: true,
              price: candidate,
              method: "analytical",
              warnings,
            };
          }
        }
      }
    } catch {
      // Faz fallback transparente para o solver numérico seguro
    }
  }

  // 2. Grade de busca determinística para bracketing e verificação de monotonicidade
  const costHint = baseInputsWithoutPrice.get("custo") ?? Decimal.from("50");
  const rawGridStrings = [
    "0.01",
    "0.50",
    "1.00",
    "5.00",
    "8.00",
    "15.00",
    "29.00",
    "50.00",
    "79.00",
    "100.00",
    "120.00",
    "150.00",
    "200.00",
    "350.00",
    "500.00",
    "1000.00",
    "2500.00",
    "5000.00",
    "15000.00",
    "50000.00",
    "200000.00",
    "1000000.00",
    "10000000.00",
  ];
  const gridCandidates: Decimal[] = rawGridStrings.map((s) => Decimal.from(s));
  if (costHint.gt(Decimal.ZERO)) {
    for (const mult of ["0.8", "1.0", "1.25", "1.5", "2.0", "3.0", "5.0", "10.0"]) {
      const p = costHint.mul(mult);
      if (p.gte(minPrice) && p.lte(maxPrice)) {
        gridCandidates.push(p);
      }
    }
  }

  gridCandidates.sort((a, b) => a.cmp(b));
  const uniqueGrid: Decimal[] = [];
  for (const p of gridCandidates) {
    if (uniqueGrid.length === 0 || !uniqueGrid[uniqueGrid.length - 1].eq(p)) {
      uniqueGrid.push(p);
    }
  }

  interface SamplePoint {
    price: Decimal;
    netRev: Decimal;
    residual: Decimal;
    valid: boolean; // netRev > 0 && residual >= 0
  }

  const samples: SamplePoint[] = [];
  let prevPositiveResidual: Decimal | null = null;
  let nonMonotonic = false;

  for (const p of uniqueGrid) {
    const out = evalAtPrice(p);
    if (!out) continue;
    const res = residualAt(out);
    const hasPosRev = out.receitaLiquida.gt(Decimal.ZERO);
    if (hasPosRev) {
      if (prevPositiveResidual !== null && res.lt(prevPositiveResidual.sub("0.01"))) {
        nonMonotonic = true;
      }
      prevPositiveResidual = res;
    }
    samples.push({
      price: p,
      netRev: out.receitaLiquida,
      residual: res,
      valid: hasPosRev && res.gte(Decimal.ZERO),
    });
  }

  if (nonMonotonic) {
    warnings.push({
      code: "CUSTOM_FORMULA_NON_MONOTONIC",
      severity: "warning",
      message:
        "A fórmula customizada apresenta comportamento não-monotônico (aumentar o preço reduz a margem em determinada faixa). O sistema selecionou o menor preço viável encontrado.",
    });
  }

  const firstValidIdx = samples.findIndex((s) => s.valid);
  if (firstValidIdx < 0) {
    return {
      feasible: false,
      reasonCode: "SOLVER_NO_FEASIBLE_PRICE",
      message:
        "Não existe preço de venda até R$ 10.000.000,00 que atinja a margem desejada com as alíquotas e taxas desta fórmula.",
      warnings,
    };
  }

  if (firstValidIdx === 0) {
    return {
      feasible: true,
      price: samples[0].price,
      method: "numerical_secant_bisection",
      warnings,
    };
  }

  // Refinamento híbrido Secante + Bisseção no intervalo `[low, high]`
  let low = samples[firstValidIdx - 1].price;
  let fLow = samples[firstValidIdx - 1].netRev.gt(Decimal.ZERO)
    ? samples[firstValidIdx - 1].residual
    : samples[firstValidIdx - 1].netRev.sub(Decimal.ONE);
  let high = samples[firstValidIdx].price;
  let fHigh = samples[firstValidIdx].residual;

  const priceEps = Decimal.from("0.000001");
  const resEps = Decimal.from("0.0000001");
  const two = Decimal.from("2");

  for (let iter = 0; iter < FORMULA_SECURITY_LIMITS.MAX_SOLVER_ITERATIONS; iter++) {
    if (Date.now() > solverDeadline) break;
    const width = high.sub(low);
    if (width.lte(priceEps) || fHigh.abs().lte(resEps)) {
      break;
    }

    let nextPrice: Decimal | null = null;
    const denom = fHigh.sub(fLow);
    if (!denom.isZero() && fLow.lt(Decimal.ZERO) && fHigh.gt(Decimal.ZERO)) {
      // Interpolação secante salvaguardada dentro de [low + 10% width, high - 10% width]
      const secant = high.sub(fHigh.mul(width).div(denom));
      const guardMargin = width.mul("0.10");
      if (secant.gt(low.add(guardMargin)) && secant.lt(high.sub(guardMargin))) {
        nextPrice = secant;
      }
    }
    if (!nextPrice) {
      nextPrice = low.add(high).div(two);
    }

    const midOut = evalAtPrice(nextPrice);
    if (!midOut || midOut.receitaLiquida.lte(Decimal.ZERO)) {
      low = nextPrice;
      fLow = midOut ? midOut.receitaLiquida.sub(Decimal.ONE) : Decimal.from("-1");
      continue;
    }

    const fMid = residualAt(midOut);
    if (fMid.gte(Decimal.ZERO)) {
      high = nextPrice;
      fHigh = fMid;
    } else {
      low = nextPrice;
      fLow = fMid;
    }
  }

  const finalCheck = evalAtPrice(high);
  if (!finalCheck || finalCheck.receitaLiquida.lte(Decimal.ZERO)) {
    return {
      feasible: false,
      reasonCode: "SOLVER_NO_FEASIBLE_PRICE",
      message: "Não foi possível convergir para um preço com receita líquida positiva.",
      warnings,
    };
  }

  const achievedRatio = finalCheck.margemRs.div(finalCheck.receitaLiquida);
  if (achievedRatio.sub(targetMarginRatio).abs().gt("0.0002")) {
    warnings.push({
      code: "CUSTOM_FORMULA_PIECEWISE_DISCONTINUITY",
      severity: "info",
      message:
        "A fórmula possui condicional por faixa que gera salto de margem; foi retornado o menor preço que garante ao menos a margem desejada.",
    });
  }

  return {
    feasible: true,
    price: high,
    method: "numerical_secant_bisection",
    warnings,
  };
}
