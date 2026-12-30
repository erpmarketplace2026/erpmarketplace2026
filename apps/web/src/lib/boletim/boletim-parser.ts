export interface ParsedBoletimItem {
  codigoMaterial: string;
  unidade: string;
  descricao: string;
  ncm: string;
  quantidadeTotal: number;
  valorTotalNf: number;
  custoUnitarioReal: number;
  ipiPct: number;
  icmsPct: number;
  custoFinalComIpi: number;
  linhasAgrupadas: number;
}

export interface ParsedBoletimInvoice {
  numeroNf: string;
  codigoFornecedor: string | null;
  fornecedor: string;
  dataRecebimentoMaterial: string | null;
  dataEmissaoNf: string | null;
  itens: ParsedBoletimItem[];
}

export interface CostComparisonInput {
  produtoId: string | null;
  custoAnterior: number | null;
  ipiAnterior: number | null;
  custoNovo: number;
  ipiNovo: number;
}

export interface CostComparisonOutcome {
  shouldAlert: boolean;
  tipo: "alteracao_custo" | "nao_cadastrado";
  custoAnterior: number | null;
  ipiAnterior: number | null;
  custoNovo: number;
  ipiNovo: number;
  custoFinalAnterior: number | null;
  custoFinalNovo: number;
  variacaoPercentual: number | null;
}

function round4(n: number): number {
  return Math.round((n + Number.EPSILON) * 10000) / 10000;
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/**
 * Converte números em formato brasileiro ("8.840,00" -> 8840, "52.635,55" -> 52635.55, "3,25" -> 3.25).
 */
export function parsePtBrBoletimNumber(raw: string | number | null | undefined): number {
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? raw : 0;
  }
  if (raw == null) return 0;
  const cleaned = String(raw)
    .replace(/R\$/gi, "")
    .trim();
  if (!cleaned) return 0;

  const normalized = cleaned.includes(",")
    ? cleaned.replace(/\./g, "").replace(",", ".")
    : cleaned;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : 0;
}

function extractSupplierAndNfHeader(blockLines: string[]): {
  numeroNf: string;
  codigoFornecedor: string | null;
  fornecedor: string;
  dataEmissaoNf: string | null;
} {
  let numeroNf = "";
  let codigoFornecedor: string | null = null;
  let fornecedor = "";
  let dataEmissaoNf: string | null = null;

  for (let i = 0; i < blockLines.length; i++) {
    const line = blockLines[i];
    if (/Dados\s+do\s+Fornecedor/i.test(line) && /Nota\s+Fiscal/i.test(line)) {
      // Procura a próxima linha não vazia com pipes contendo os valores
      for (let j = i + 1; j < Math.min(i + 5, blockLines.length); j++) {
        const candidate = blockLines[j].trim();
        if (!candidate || /^[-*=]+$/.test(candidate)) continue;
        if (!candidate.includes("|")) continue;

        const cells = candidate.split("|").map((c) => c.trim());
        const rawSupplier = cells[0] || "";
        const supplierMatch = rawSupplier.match(/^([0-9A-Za-z/.-]+)\s*-\s*(.+)$/);
        if (supplierMatch) {
          codigoFornecedor = supplierMatch[1].trim();
          fornecedor = supplierMatch[2].trim();
        } else {
          fornecedor = rawSupplier;
        }

        // Célula 1: ex: "2    000017832" ou "1    000262330" (Série + Número NF)
        const rawNfCell = cells[1] || "";
        const nfTokens = rawNfCell.split(/\s+/).filter(Boolean);
        if (nfTokens.length > 0) {
          numeroNf = nfTokens[nfTokens.length - 1].trim();
        }

        // Célula 4: Emissão (ex: "21/12/2026")
        if (cells[4] && /\d{2}\/\d{2}\/\d{4}/.test(cells[4])) {
          dataEmissaoNf = cells[4].trim();
        }
        break;
      }
      if (numeroNf || fornecedor) break;
    }
  }

  return {
    numeroNf,
    codigoFornecedor,
    fornecedor,
    dataEmissaoNf,
  };
}

function parseSingleBoletimBlock(blockText: string): ParsedBoletimInvoice | null {
  const lines = blockText.split(/\r?\n/);
  const receivedMatch = blockText.match(
    /Material\s+recebido\s+em:\s*(\d{2}\/\d{2}\/\d{4})/i
  );
  const dataRecebimentoMaterial = receivedMatch ? receivedMatch[1] : null;

  const { numeroNf, codigoFornecedor, fornecedor, dataEmissaoNf } =
    extractSupplierAndNfHeader(lines);

  // Localiza início da seção "DADOS DA NOTA FISCAL" ou cabeçalho "Codigo Material|UN|"
  let startIdx = lines.findIndex((l) => /DADOS\s+DA\s+NOTA\s+FISCAL/i.test(l));
  if (startIdx === -1) {
    startIdx = lines.findIndex((l) => /Codigo\s+Material\s*\|/i.test(l));
  }
  if (startIdx === -1) {
    return null;
  }

  interface Accumulator {
    codigoMaterial: string;
    unidade: string;
    descricao: string;
    ncm: string;
    quantidadeTotal: number;
    valorTotalNf: number;
    weightedIpiSum: number;
    weightedIcmsSum: number;
    fallbackIpi: number;
    fallbackIcms: number;
    linhasAgrupadas: number;
  }

  const grouped = new Map<string, Accumulator>();

  for (let i = startIdx + 1; i < lines.length; i++) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    // Fim da tabela de itens
    if (
      /TOTAIS\s+DA\s+NOTA\s+FISCAL/i.test(trimmed) ||
      /DESDOBRAMENTO\s+DE\s+DUPLICATAS/i.test(trimmed) ||
      /^-{5,}\s*VISTOS/i.test(trimmed)
    ) {
      break;
    }

    if (
      /^[-*=]{5,}$/.test(trimmed) ||
      /^Codigo\s+Material\s*\|/i.test(trimmed) ||
      /^Observa[çc][ãa]o\s+Ped:/i.test(trimmed)
    ) {
      continue;
    }

    if (!trimmed.includes("|")) continue;

    const cols = rawLine.split("|").map((c) => c.trim());
    // Layout obrigatório:
    // [0] Codigo Material | [1] UN | [2] Descr.da Mercadoria | [3] NCM | [4] Quantid. | [5] Vlr.Unit. | [6] Valor Tot | [7] IPI | [8] ICMS | [9] TES | [10] CFOP
    if (cols.length < 8) continue;

    const codigoMaterial = cols[0].trim();
    // Garante que é uma linha de item válida (código alfanumérico sem espaços internos longos e não cabeçalho)
    if (!codigoMaterial || /\s{2,}/.test(codigoMaterial) || /^Ser$/i.test(codigoMaterial)) {
      continue;
    }

    const quantidade = parsePtBrBoletimNumber(cols[4]);
    const valorTotal = parsePtBrBoletimNumber(cols[6]);
    const ipiPct = parsePtBrBoletimNumber(cols[7]);
    const icmsPct = cols[8] != null ? parsePtBrBoletimNumber(cols[8]) : 0;

    if (quantidade <= 0 || valorTotal < 0) continue;

    const key = codigoMaterial.toUpperCase();
    const existing = grouped.get(key);

    if (!existing) {
      grouped.set(key, {
        codigoMaterial: key,
        unidade: cols[1] || "",
        descricao: cols[2] || "",
        ncm: cols[3] || "",
        quantidadeTotal: quantidade,
        valorTotalNf: valorTotal,
        weightedIpiSum: valorTotal * ipiPct,
        weightedIcmsSum: valorTotal * icmsPct,
        fallbackIpi: ipiPct,
        fallbackIcms: icmsPct,
        linhasAgrupadas: 1,
      });
    } else {
      existing.quantidadeTotal += quantidade;
      existing.valorTotalNf += valorTotal;
      existing.weightedIpiSum += valorTotal * ipiPct;
      existing.weightedIcmsSum += valorTotal * icmsPct;
      existing.linhasAgrupadas += 1;
      if (!existing.descricao && cols[2]) existing.descricao = cols[2];
      if (!existing.ncm && cols[3]) existing.ncm = cols[3];
    }
  }

  if (grouped.size === 0) return null;

  const itens: ParsedBoletimItem[] = Array.from(grouped.values()).map((acc) => {
    const qty = round4(acc.quantidadeTotal);
    const valTot = round2(acc.valorTotalNf);
    // Regra 3: custo unitário real = Valor Tot / Quantid. (não usa Vlr.Unit. arredondado)
    const custoUnitarioReal = qty > 0 ? round4(valTot / qty) : 0;
    const ipiPct =
      valTot > 0 ? round4(acc.weightedIpiSum / valTot) : round4(acc.fallbackIpi);
    const icmsPct =
      valTot > 0 ? round4(acc.weightedIcmsSum / valTot) : round4(acc.fallbackIcms);
    // Regra 4: custo final com IPI = custo_unitario_real * (1 + ipi / 100)
    const custoFinalComIpi = round4(custoUnitarioReal * (1 + ipiPct / 100));

    return {
      codigoMaterial: acc.codigoMaterial,
      unidade: acc.unidade,
      descricao: acc.descricao,
      ncm: acc.ncm,
      quantidadeTotal: qty,
      valorTotalNf: valTot,
      custoUnitarioReal,
      ipiPct,
      icmsPct,
      custoFinalComIpi,
      linhasAgrupadas: acc.linhasAgrupadas,
    };
  });

  return {
    numeroNf,
    codigoFornecedor,
    fornecedor,
    dataRecebimentoMaterial,
    dataEmissaoNf,
    itens,
  };
}

/**
 * Faz o parse de um texto completo podendo conter 1 ou múltiplos Boletins de Entrada.
 */
export function parseBoletimEntradaText(fullText: string): ParsedBoletimInvoice[] {
  if (!fullText || !fullText.trim()) return [];

  // Divide caso haja múltiplos boletins no mesmo arquivo/corpo, mantendo compatibilidade com 1 boletim
  const splitParts = fullText.split(/(?=BOLETIM\s+DE\s+ENTRADA\s+Material\s+recebido)/i);
  const blocks = splitParts.length > 1 ? splitParts : [fullText];

  const results: ParsedBoletimInvoice[] = [];
  for (const block of blocks) {
    const parsed = parseSingleBoletimBlock(block);
    if (parsed && parsed.itens.length > 0) {
      results.push(parsed);
    }
  }

  // Fallback se o cabeçalho "BOLETIM DE ENTRADA Material recebido" veio com quebra diferente
  if (results.length === 0 && blocks.length > 1) {
    const single = parseSingleBoletimBlock(fullText);
    if (single && single.itens.length > 0) {
      results.push(single);
    }
  }

  return results;
}

/**
 * Regra de Comparação & Tolerância (Item 3):
 * - Código não encontrado no ERP => alerta `nao_cadastrado`.
 * - Produto encontrado sem custo anterior cadastrado => alerta `alteracao_custo`.
 * - Produto encontrado com custo anterior => compara custo final c/ IPI;
 *   ignora diferenças irrelevantes de arredondamento (<= R$ 0,01 OU < 0,5%).
 */
export function evaluateBoletimCostComparison(
  input: CostComparisonInput
): CostComparisonOutcome {
  const custoNovo = round4(input.custoNovo);
  const ipiNovo = round4(input.ipiNovo);
  const custoFinalNovo = round4(custoNovo * (1 + ipiNovo / 100));

  if (!input.produtoId) {
    return {
      shouldAlert: true,
      tipo: "nao_cadastrado",
      custoAnterior: null,
      ipiAnterior: null,
      custoNovo,
      ipiNovo,
      custoFinalAnterior: null,
      custoFinalNovo,
      variacaoPercentual: null,
    };
  }

  const hasPreviousCost =
    input.custoAnterior !== null &&
    input.custoAnterior !== undefined &&
    Number.isFinite(input.custoAnterior) &&
    input.custoAnterior > 0;

  if (!hasPreviousCost) {
    return {
      shouldAlert: true,
      tipo: "alteracao_custo",
      custoAnterior: null,
      ipiAnterior: input.ipiAnterior != null ? round4(input.ipiAnterior) : null,
      custoNovo,
      ipiNovo,
      custoFinalAnterior: null,
      custoFinalNovo,
      variacaoPercentual: null,
    };
  }

  const custoAnterior = round4(input.custoAnterior!);
  const ipiAnterior = round4(input.ipiAnterior ?? 0);
  const custoFinalAnterior = round4(custoAnterior * (1 + ipiAnterior / 100));

  const diffAbs = Math.abs(custoFinalNovo - custoFinalAnterior);
  const variacaoPercentual =
    custoFinalAnterior > 0
      ? round4(((custoFinalNovo - custoFinalAnterior) / custoFinalAnterior) * 100)
      : 0;

  // Tolerância: ignora se diferença absoluta <= R$ 0,01 OU variação absoluta < 0,5%
  const withinTolerance =
    diffAbs <= 0.01 + 1e-9 || Math.abs(variacaoPercentual) < 0.5 - 1e-9;

  return {
    shouldAlert: !withinTolerance,
    tipo: "alteracao_custo",
    custoAnterior,
    ipiAnterior,
    custoNovo,
    ipiNovo,
    custoFinalAnterior,
    custoFinalNovo,
    variacaoPercentual,
  };
}
