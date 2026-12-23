/**
 * Aritmética Decimal Exata em Ponto Fixo sobre `BigInt` (Zero Dependências / Zero Float Binário)
 *
 * Especificação:
 * - Escala interna fixa: `DECIMAL_SCALE_DIGITS = 12` (`10^12 = 1_000_000_000_000`).
 *   Suporta valores monetários (2 casas), alíquotas com 4+ casas (ex.: `77,38% = 0.7738`,
 *   `9,75% = 0.0975`) e multiplicações/divisões intermediárias sem erro de ponto flutuante
 *   binário IEEE-754 (`0.1 + 0.2 === 0.3` exato).
 * - Nenhuma operação aritmética (`+`, `-`, `*`, `/`) é executada em `number`.
 *   Entradas `string` são convertidas dígito a dígito diretamente para `BigInt`; entradas
 *   `number` (quando oriundas de JSON/DB) são normalizadas via representação textual decimal
 *   antes de qualquer cálculo.
 * - Regras explícitas de arredondamento documentadas:
 *   - `HALF_UP` (padrão comercial/fiscal e planilhas Excel): `.5` arredonda para longe de zero.
 *   - `HALF_EVEN` (ABNT NBR 5891 / bancário): `.5` arredonda para o dígito par mais próximo.
 *   - `FLOOR`: em direção a -infinito.
 *   - `CEIL`: em direção a +infinito.
 *   - `TRUNC`: trunca em direção a zero.
 */

export const DECIMAL_SCALE_DIGITS = 12;

const BI_ZERO = BigInt(0);
const BI_ONE = BigInt(1);
const BI_TWO = BigInt(2);
const BI_TEN = BigInt(10);
const BI_HUNDRED = BigInt(100);

function pow10(exp: number): bigint {
  if (!Number.isInteger(exp) || exp < 0) {
    throw new RangeError(`Expoente decimal inválido: ${exp}`);
  }
  let acc = BI_ONE;
  for (let i = 0; i < exp; i++) {
    acc = acc * BI_TEN;
  }
  return acc;
}

export const DECIMAL_SCALE: bigint = pow10(DECIMAL_SCALE_DIGITS);

export type RoundingMode = "HALF_UP" | "HALF_EVEN" | "FLOOR" | "CEIL" | "TRUNC";

export type PsychologicalRoundingMode =
  | "none"
  | "cents_90_up"
  | "cents_90_nearest"
  | "cents_99_up"
  | "cents_99_nearest";

export type DecimalInput = Decimal | string | number | bigint;

export class DecimalError extends Error {
  public readonly code: "INVALID_DECIMAL" | "DIVISION_BY_ZERO";

  constructor(code: "INVALID_DECIMAL" | "DIVISION_BY_ZERO", message: string) {
    super(message);
    this.name = "DecimalError";
    this.code = code;
  }
}

function absBigInt(val: bigint): bigint {
  return val < BI_ZERO ? -val : val;
}

/**
 * Divide dois `BigInt` (`numerator / denominator`) aplicando a regra explícita de arredondamento.
 */
export function divideBigIntWithRounding(
  numerator: bigint,
  denominator: bigint,
  mode: RoundingMode = "HALF_UP"
): bigint {
  if (denominator === BI_ZERO) {
    throw new DecimalError("DIVISION_BY_ZERO", "Divisão por zero detectada no cálculo decimal.");
  }

  if (numerator === BI_ZERO) {
    return BI_ZERO;
  }

  const isNegative = (numerator < BI_ZERO) !== (denominator < BI_ZERO);
  const absNum = absBigInt(numerator);
  const absDen = absBigInt(denominator);

  const quotient = absNum / absDen;
  const remainder = absNum % absDen;

  if (remainder === BI_ZERO) {
    return isNegative ? -quotient : quotient;
  }

  let increment = false;

  switch (mode) {
    case "TRUNC":
      increment = false;
      break;
    case "FLOOR":
      increment = isNegative;
      break;
    case "CEIL":
      increment = !isNegative;
      break;
    case "HALF_UP": {
      const doubledRem = remainder * BI_TWO;
      increment = doubledRem >= absDen;
      break;
    }
    case "HALF_EVEN": {
      const doubledRem = remainder * BI_TWO;
      if (doubledRem > absDen) {
        increment = true;
      } else if (doubledRem < absDen) {
        increment = false;
      } else {
        const isOdd = quotient % BI_TWO !== BI_ZERO;
        increment = isOdd;
      }
      break;
    }
  }

  const adjusted = increment ? quotient + BI_ONE : quotient;
  return isNegative ? -adjusted : adjusted;
}

/**
 * Expande notação científica textual (ex.: `"1.5e-5"`) para string decimal pura sem float.
 */
function expandScientificString(raw: string): string {
  const match = raw.match(/^([+-]?)(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/);
  if (!match) return raw;

  const [, sign, intPart, fracPart = "", expStr] = match;
  const exp = parseInt(expStr, 10);
  const digits = intPart + fracPart;
  const dotIndex = intPart.length + exp;

  if (dotIndex <= 0) {
    return `${sign}0.${"0".repeat(-dotIndex)}${digits}`;
  }
  if (dotIndex >= digits.length) {
    return `${sign}${digits}${"0".repeat(dotIndex - digits.length)}`;
  }
  return `${sign}${digits.slice(0, dotIndex)}.${digits.slice(dotIndex)}`;
}

/**
 * Converte uma string decimal canônica (`"123.45"`, `"-0.0925"`, `"1e-4"`) em `BigInt` escalado (`10^12`).
 */
function parseCanonicalDecimalToScaled(
  rawInput: string,
  mode: RoundingMode = "HALF_UP"
): bigint {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new DecimalError("INVALID_DECIMAL", "Valor numérico vazio.");
  }

  const expanded = /[eE]/.test(trimmed) ? expandScientificString(trimmed) : trimmed;
  const match = expanded.match(/^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))$/);
  if (!match) {
    throw new DecimalError(
      "INVALID_DECIMAL",
      `Formato decimal inválido: "${rawInput}". Use ponto como separador canônico ou Decimal.parsePtBr().`
    );
  }

  const signStr = match[1];
  const intDigits = match[2] ?? "0";
  const fracDigits = match[3] ?? match[4] ?? "";
  const isNegative = signStr === "-";

  const intBig = BigInt(intDigits) * DECIMAL_SCALE;

  let fracBig = BI_ZERO;
  if (fracDigits.length > 0) {
    if (fracDigits.length <= DECIMAL_SCALE_DIGITS) {
      const padded = fracDigits.padEnd(DECIMAL_SCALE_DIGITS, "0");
      fracBig = BigInt(padded);
    } else {
      const extraLen = fracDigits.length - DECIMAL_SCALE_DIGITS;
      const divisor = pow10(extraLen);
      fracBig = divideBigIntWithRounding(BigInt(fracDigits), divisor, mode);
    }
  }

  const total = intBig + fracBig;
  if (total === BI_ZERO) return BI_ZERO;
  return isNegative ? -total : total;
}

export class Decimal {
  public static readonly ZERO = new Decimal(BI_ZERO);
  public static readonly ONE = new Decimal(DECIMAL_SCALE);
  public static readonly HUNDRED = new Decimal(BI_HUNDRED * DECIMAL_SCALE);

  private readonly scaled: bigint;

  private constructor(scaled: bigint) {
    this.scaled = scaled;
  }

  public static fromScaled(scaled: bigint): Decimal {
    if (scaled === BI_ZERO) return Decimal.ZERO;
    return new Decimal(scaled);
  }

  public static from(input: DecimalInput, mode: RoundingMode = "HALF_UP"): Decimal {
    if (input instanceof Decimal) {
      return input;
    }
    if (typeof input === "bigint") {
      return Decimal.fromScaled(input * DECIMAL_SCALE);
    }
    if (typeof input === "number") {
      if (!Number.isFinite(input)) {
        throw new DecimalError(
          "INVALID_DECIMAL",
          `Número não finito recebido no motor decimal: ${String(input)}`
        );
      }
      if (Object.is(input, -0) || input === 0) {
        return Decimal.ZERO;
      }
      return Decimal.fromScaled(parseCanonicalDecimalToScaled(String(input), mode));
    }
    if (typeof input === "string") {
      return Decimal.fromScaled(parseCanonicalDecimalToScaled(input, mode));
    }
    throw new DecimalError("INVALID_DECIMAL", "Tipo de entrada inválido para Decimal.");
  }

  /**
   * Converte string no padrão brasileiro (`"R$ 1.545,00"`, `"77,38%"`, `"58,24"`) para `Decimal`.
   * Nota: para percentuais, retorna o número em pontos (ex.: `"77,38%"` -> `77.38`).
   * Use `Decimal.fromPctPoints` quando desejar razão `0..1` (`0.7738`).
   */
  public static parsePtBr(raw: string): Decimal {
    const cleaned = raw
      .replace(/[R$\s%]/gi, "")
      .trim();
    if (!cleaned) {
      throw new DecimalError("INVALID_DECIMAL", `Valor brasileiro vazio: "${raw}"`);
    }

    const lastComma = cleaned.lastIndexOf(",");
    const lastDot = cleaned.lastIndexOf(".");
    let canonical = cleaned;

    if (lastComma > lastDot) {
      canonical = cleaned.replace(/\./g, "").replace(",", ".");
    } else if (lastDot > lastComma && lastComma >= 0) {
      canonical = cleaned.replace(/,/g, "");
    }

    return Decimal.from(canonical);
  }

  /**
   * Converte pontos percentuais (`0..100`, ex.: `"11.5"` para 11,5%) em razão decimal (`0..1`, `"0.115"`).
   */
  public static fromPctPoints(pctPoints: DecimalInput): Decimal {
    return Decimal.from(pctPoints).div(Decimal.HUNDRED);
  }

  /**
   * Converte uma razão (`0..1`, ex.: `"0.4506"`) em pontos percentuais (`"45.06"`).
   */
  public toPctPoints(): Decimal {
    return this.mul(Decimal.HUNDRED);
  }

  public getRawScaled(): bigint {
    return this.scaled;
  }

  public isZero(): boolean {
    return this.scaled === BI_ZERO;
  }

  public isPositive(): boolean {
    return this.scaled > BI_ZERO;
  }

  public isNegative(): boolean {
    return this.scaled < BI_ZERO;
  }

  public neg(): Decimal {
    if (this.scaled === BI_ZERO) return Decimal.ZERO;
    return new Decimal(-this.scaled);
  }

  public abs(): Decimal {
    return this.scaled < BI_ZERO ? new Decimal(-this.scaled) : this;
  }

  public cmp(other: DecimalInput): -1 | 0 | 1 {
    const o = Decimal.from(other);
    if (this.scaled < o.scaled) return -1;
    if (this.scaled > o.scaled) return 1;
    return 0;
  }

  public eq(other: DecimalInput): boolean {
    return this.cmp(other) === 0;
  }

  public gt(other: DecimalInput): boolean {
    return this.cmp(other) === 1;
  }

  public gte(other: DecimalInput): boolean {
    return this.cmp(other) >= 0;
  }

  public lt(other: DecimalInput): boolean {
    return this.cmp(other) === -1;
  }

  public lte(other: DecimalInput): boolean {
    return this.cmp(other) <= 0;
  }

  public static min(a: DecimalInput, b: DecimalInput): Decimal {
    const da = Decimal.from(a);
    const db = Decimal.from(b);
    return da.lte(db) ? da : db;
  }

  public static max(a: DecimalInput, b: DecimalInput): Decimal {
    const da = Decimal.from(a);
    const db = Decimal.from(b);
    return da.gte(db) ? da : db;
  }

  public add(other: DecimalInput): Decimal {
    const o = Decimal.from(other);
    return Decimal.fromScaled(this.scaled + o.scaled);
  }

  public sub(other: DecimalInput): Decimal {
    const o = Decimal.from(other);
    return Decimal.fromScaled(this.scaled - o.scaled);
  }

  public mul(other: DecimalInput, mode: RoundingMode = "HALF_UP"): Decimal {
    const o = Decimal.from(other);
    if (this.scaled === BI_ZERO || o.scaled === BI_ZERO) {
      return Decimal.ZERO;
    }
    const product = this.scaled * o.scaled;
    return Decimal.fromScaled(divideBigIntWithRounding(product, DECIMAL_SCALE, mode));
  }

  public div(other: DecimalInput, mode: RoundingMode = "HALF_UP"): Decimal {
    const o = Decimal.from(other);
    if (o.scaled === BI_ZERO) {
      throw new DecimalError("DIVISION_BY_ZERO", "Divisão por zero no motor de precificação.");
    }
    if (this.scaled === BI_ZERO) {
      return Decimal.ZERO;
    }
    const scaledNumerator = this.scaled * DECIMAL_SCALE;
    return Decimal.fromScaled(divideBigIntWithRounding(scaledNumerator, o.scaled, mode));
  }

  /**
   * Arredonda o `Decimal` para `decimals` casas decimais (`0..12`) preservando instância `Decimal`.
   */
  public round(decimals = 2, mode: RoundingMode = "HALF_UP"): Decimal {
    if (!Number.isInteger(decimals) || decimals < 0 || decimals > DECIMAL_SCALE_DIGITS) {
      throw new RangeError(
        `Casas decimais fora do intervalo permitido (0..${DECIMAL_SCALE_DIGITS}): ${decimals}`
      );
    }
    if (decimals === DECIMAL_SCALE_DIGITS) {
      return this;
    }
    const step = pow10(DECIMAL_SCALE_DIGITS - decimals);
    const roundedUnits = divideBigIntWithRounding(this.scaled, step, mode);
    return Decimal.fromScaled(roundedUnits * step);
  }

  /**
   * Formata em string canônica com ponto decimal (ex.: `"164.90"`, `"-12.34"`),
   * 100% via `BigInt`, sem converter para `number`.
   */
  public toFixed(decimals = 2, mode: RoundingMode = "HALF_UP"): string {
    if (!Number.isInteger(decimals) || decimals < 0 || decimals > DECIMAL_SCALE_DIGITS) {
      throw new RangeError(
        `Casas decimais fora do intervalo permitido (0..${DECIMAL_SCALE_DIGITS}): ${decimals}`
      );
    }

    const step = pow10(DECIMAL_SCALE_DIGITS - decimals);
    const roundedUnits = divideBigIntWithRounding(this.scaled, step, mode);
    const isNeg = roundedUnits < BI_ZERO && roundedUnits !== BI_ZERO;
    const absUnits = absBigInt(roundedUnits);

    if (decimals === 0) {
      return `${isNeg ? "-" : ""}${absUnits.toString()}`;
    }

    const unitBase = pow10(decimals);
    const intPart = (absUnits / unitBase).toString();
    const fracPart = (absUnits % unitBase).toString().padStart(decimals, "0");
    return `${isNeg ? "-" : ""}${intPart}.${fracPart}`;
  }

  /**
   * Retorna string decimal canônica sem zeros à direita desnecessários (ex.: `"0.0925"`, `"164.9"`).
   */
  public toCanonicalString(): string {
    const full = this.toFixed(DECIMAL_SCALE_DIGITS, "TRUNC");
    return full.replace(/\.?0+$/, "") || "0";
  }

  /**
   * Garante serialização JSON segura (Next.js Route Handlers / RSC / Supabase JSONB)
   * como string decimal exata, evitando `TypeError: Do not know how to serialize a BigInt`.
   */
  public toJSON(): string {
    return this.toCanonicalString();
  }

  /**
   * Formata valor monetário no padrão brasileiro (ex.: `"R$ 1.545,00"`, `"-R$ 12,30"`).
   */
  public formatBRL(decimals = 2, mode: RoundingMode = "HALF_UP"): string {
    const fixed = this.toFixed(decimals, mode);
    const isNeg = fixed.startsWith("-");
    const unsigned = isNeg ? fixed.slice(1) : fixed;
    const [intRaw, fracRaw] = unsigned.split(".");
    const intFormatted = intRaw.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
    const numberPart = fracRaw !== undefined ? `${intFormatted},${fracRaw}` : intFormatted;
    return isNeg ? `-R$ ${numberPart}` : `R$ ${numberPart}`;
  }

  /**
   * Formata um valor que já está em pontos percentuais (`45.06` -> `"45,06%"`).
   */
  public formatPctPoints(decimals = 2, mode: RoundingMode = "HALF_UP"): string {
    const fixed = this.toFixed(decimals, mode);
    const isNeg = fixed.startsWith("-");
    const unsigned = isNeg ? fixed.slice(1) : fixed;
    const [intRaw, fracRaw] = unsigned.split(".");
    const intFormatted = intRaw.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
    const numberPart = fracRaw !== undefined ? `${intFormatted},${fracRaw}` : intFormatted;
    return `${isNeg ? "-" : ""}${numberPart}%`;
  }

  /**
   * Formata uma razão (`0..1`, ex.: `0.4506`) diretamente no padrão brasileiro (`"45,06%"`).
   */
  public formatRatioAsPct(decimals = 2, mode: RoundingMode = "HALF_UP"): string {
    return this.toPctPoints().formatPctPoints(decimals, mode);
  }
}

/**
 * Aplica arredondamento psicológico ao preço sugerido (ex.: final `,90` ou `,99`).
 *
 * Modos:
 * - `none`: arredonda apenas para 2 casas decimais (`HALF_UP`).
 * - `cents_90_up`: menor preço positivo terminado em `,90` que seja `>= exactPrice` (arredondado em 2 casas),
 *   garantindo que a margem desejada não caia abaixo do alvo em fórmulas monotônicas.
 * - `cents_90_nearest`: preço positivo terminado em `,90` mais próximo do preço exato (empates sobem).
 * - `cents_99_up`: menor preço positivo terminado em `,99` que seja `>= exactPrice`.
 * - `cents_99_nearest`: preço positivo terminado em `,99` mais próximo do preço exato.
 */
export function applyPsychologicalPriceRounding(
  exactPrice: Decimal,
  strategy: PsychologicalRoundingMode = "none"
): Decimal {
  const base2 = exactPrice.round(2, "HALF_UP");
  if (strategy === "none" || base2.lte(Decimal.ZERO)) {
    return base2;
  }

  const targetCentsStr =
    strategy === "cents_90_up" || strategy === "cents_90_nearest" ? "0.90" : "0.99";
  const targetCents = Decimal.from(targetCentsStr);
  const floorInt = base2.round(0, "FLOOR");
  const candidateSameInt = floorInt.add(targetCents);

  const isUpMode = strategy === "cents_90_up" || strategy === "cents_99_up";
  if (isUpMode) {
    return candidateSameInt.gte(base2) ? candidateSameInt : candidateSameInt.add(Decimal.ONE);
  }

  // Modo `nearest`: compara distância entre `(floorInt - 1) + cents`, `floorInt + cents` e `(floorInt + 1) + cents`
  const candidates: Decimal[] = [];
  const prevCandidate = floorInt.sub(Decimal.ONE).add(targetCents);
  if (prevCandidate.gt(Decimal.ZERO)) {
    candidates.push(prevCandidate);
  }
  if (candidateSameInt.gt(Decimal.ZERO)) {
    candidates.push(candidateSameInt);
  }
  candidates.push(floorInt.add(Decimal.ONE).add(targetCents));

  let best = candidates[0];
  let bestDiff = base2.sub(best).abs();

  for (let i = 1; i < candidates.length; i++) {
    const c = candidates[i];
    const diff = base2.sub(c).abs();
    // Em caso de empate exato (`diff.eq(bestDiff)`), prefere o candidato maior (`c > best`)
    if (diff.lt(bestDiff) || (diff.eq(bestDiff) && c.gt(best))) {
      best = c;
      bestDiff = diff;
    }
  }

  return best;
}
