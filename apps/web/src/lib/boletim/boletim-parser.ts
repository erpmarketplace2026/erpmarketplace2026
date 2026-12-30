export interface BoletimAttachmentPayload {
  nome?: string | null;
  mimeType?: string | null;
  texto?: string | null;
  base64?: string | null;
}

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
  fornecedorNomeLimpo: string;
  dataRecebimentoBr: string | null;
  dataEmissaoBr: string | null;
  dataEntradaIso: string | null;
  itens: ParsedBoletimItem[];
}

export interface ExistingProtheusTriageRow {
  id: string;
  codigo_material: string;
  custo_anterior: number | null;
  custo_atual: number;
  ipi_anterior: number | null;
  ipi_atual: number;
  custo_final_anterior: number | null;
  custo_final_atual: number;
  variacao_custo_pct: number | null;
  variacao_ipi_diff: number | null;
  status: "novo" | "alterado" | "sincronizado" | "ignorado";
  alteracao_pendente: boolean;
  produto_erp_id: string | null;
}

export interface EvaluatedProtheusTriageUpsert {
  isNewCode: boolean;
  hasRelevantChange: boolean;
  shouldNotifyTelegram: boolean;
  custoAnterior: number | null;
  custoAtual: number;
  ipiAnterior: number | null;
  ipiAtual: number;
  custoFinalAnterior: number | null;
  custoFinalAtual: number;
  variacaoCustoPct: number | null;
  variacaoIpiDiff: number | null;
  status: "novo" | "alterado" | "sincronizado" | "ignorado";
  alteracaoPendente: boolean;
}

function round4(n: number): number {
  return Math.round((n + Number.EPSILON) * 10000) / 10000;
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/**
 * Converte data brasileira DD/MM/YYYY para YYYY-MM-DD.
 */
export function brDateToIsoDate(brDate: string | null | undefined): string | null {
  if (!brDate) return null;
  const m = brDate.trim().match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!m) return null;
  const [, dd, mm, yyyy] = m;
  return `${yyyy}-${mm}-${dd}`;
}

/**
 * Converte números no padrão brasileiro ("52.635,55" -> 52635.55; "3,25" -> 3.25).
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

/**
 * Extrai apenas os textos de anexos (.txt já decodificados em anexos[].texto) que contenham
 * "BOLETIM DE ENTRADA". Como fallback, aceita corpoTexto quando anexos estiver vazio ou sem texto.
 */
export function extractValidBoletimTextsFromPayload(params: {
  corpoTexto?: string | null;
  anexos?: BoletimAttachmentPayload[] | null;
}): string[] {
  const validTexts: string[] = [];
  const anexos = params.anexos ?? [];

  for (const anexo of anexos) {
    let txt = anexo.texto ?? "";
    if (!txt && anexo.base64 && (anexo.mimeType || "").startsWith("text/")) {
      const cleanB64 = anexo.base64.replace(/^data:[^;]+;base64,/i, "").trim();
      if (cleanB64) {
        txt = Buffer.from(cleanB64, "base64").toString("utf8");
      }
    }
    if (txt && /BOLETIM\s+DE\s+ENTRADA/i.test(txt)) {
      validTexts.push(txt);
    }
  }

  // Fallback para corpoTexto caso anexos esteja vazio ou nenhum anexo contenha o boletim
  if (
    validTexts.length === 0 &&
    params.corpoTexto &&
    /BOLETIM\s+DE\s+ENTRADA/i.test(params.corpoTexto)
  ) {
    validTexts.push(params.corpoTexto);
  }

  return validTexts;
}

function extractSupplierAndNfHeader(blockLines: string[]): {
  numeroNf: string;
  codigoFornecedor: string | null;
  fornecedor: string;
  fornecedorNomeLimpo: string;
  dataEmissaoBr: string | null;
} {
  let numeroNf = "";
  let codigoFornecedor: string | null = null;
  let fornecedor = "";
  let fornecedorNomeLimpo = "";
  let dataEmissaoBr: string | null = null;

  for (let i = 0; i < blockLines.length; i++) {
    const line = blockLines[i];
    if (/Dados\s+do\s+Fornecedor/i.test(line) && /Nota\s+Fiscal/i.test(line)) {
      for (let j = i + 1; j < Math.min(i + 5, blockLines.length); j++) {
        const candidate = blockLines[j].trim();
        if (!candidate || /^[-*=]+$/.test(candidate)) continue;
        if (!candidate.includes("|")) continue;

        const cells = candidate.split("|").map((c) => c.trim());
        const rawSupplier = cells[0] || "";
        fornecedor = rawSupplier;

        const supplierMatch = rawSupplier.match(/^([0-9A-Za-z/.-]+)\s*-\s*(.+)$/);
        if (supplierMatch) {
          codigoFornecedor = supplierMatch[1].trim();
          fornecedorNomeLimpo = supplierMatch[2].trim();
        } else {
          fornecedorNomeLimpo = rawSupplier;
        }

        // Coluna Nota Fiscal: ex: "2    000017832" ou "1    000262330"
        const rawNfCell = cells[1] || "";
        const nfTokens = rawNfCell.split(/\s+/).filter(Boolean);
        if (nfTokens.length > 0) {
          numeroNf = nfTokens[nfTokens.length - 1].trim();
        }

        // Coluna Emissão: ex: "21/12/2026"
        if (cells[4]) {
          const emMatch = cells[4].match(/(\d{2}\/\d{2}\/\d{4})/);
          if (emMatch) dataEmissaoBr = emMatch[1];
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
    fornecedorNomeLimpo,
    dataEmissaoBr,
  };
}

function parseSingleBoletimBlock(blockText: string): ParsedBoletimInvoice | null {
  if (!/BOLETIM\s+DE\s+ENTRADA/i.test(blockText)) return null;

  const lines = blockText.split(/\r?\n/);
  const receivedMatch = blockText.match(
    /Material\s+recebido\s+em:\s*(\d{2}\/\d{2}\/\d{4})/i
  );
  const dataRecebimentoBr = receivedMatch ? receivedMatch[1] : null;

  const {
    numeroNf,
    codigoFornecedor,
    fornecedor,
    fornecedorNomeLimpo,
    dataEmissaoBr,
  } = extractSupplierAndNfHeader(lines);

  const dataEntradaIso =
    brDateToIsoDate(dataRecebimentoBr) ?? brDateToIsoDate(dataEmissaoBr);

  let startIdx = lines.findIndex((l) => /DADOS\s+DA\s+NOTA\s+FISCAL/i.test(l));
  if (startIdx === -1) {
    startIdx = lines.findIndex((l) => /Codigo\s+Material\s*\|/i.test(l));
  }
  if (startIdx === -1) return null;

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
    // Codigo Material | UN | Descr.da Mercadoria | NCM | Quantid. | Vlr.Unit. | Valor Tot | IPI | ICMS | TES | CFOP
    if (cols.length < 8) continue;

    const codigoMaterial = cols[0].trim();
    if (
      !codigoMaterial ||
      /\s{2,}/.test(codigoMaterial) ||
      /^Ser$/i.test(codigoMaterial)
    ) {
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
        unidade: cols[1] || "UN",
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
    const qty = round2(acc.quantidadeTotal);
    const valTot = round2(acc.valorTotalNf);
    // Regra 3: custo unitário real = (Valor Tot / Quantid.) com 4 casas decimais
    const custoUnitarioReal = acc.quantidadeTotal > 0 ? round4(valTot / acc.quantidadeTotal) : 0;
    const ipiPct =
      valTot > 0 ? round2(acc.weightedIpiSum / valTot) : round2(acc.fallbackIpi);
    const icmsPct =
      valTot > 0 ? round2(acc.weightedIcmsSum / valTot) : round2(acc.fallbackIcms);
    // Regra 4: custo final com IPI = custo_unitario * (1 + ipi / 100)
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
    fornecedorNomeLimpo,
    dataRecebimentoBr,
    dataEmissaoBr,
    dataEntradaIso,
    itens,
  };
}

export function parseBoletimEntradaText(fullText: string): ParsedBoletimInvoice[] {
  if (!fullText || !/BOLETIM\s+DE\s+ENTRADA/i.test(fullText)) return [];

  const splitParts = fullText.split(/(?=BOLETIM\s+DE\s+ENTRADA\s+Material\s+recebido)/i);
  const blocks = splitParts.length > 1 ? splitParts : [fullText];

  const results: ParsedBoletimInvoice[] = [];
  for (const block of blocks) {
    const parsed = parseSingleBoletimBlock(block);
    if (parsed && parsed.itens.length > 0) {
      results.push(parsed);
    }
  }

  if (results.length === 0 && blocks.length > 1) {
    const fallback = parseSingleBoletimBlock(fullText);
    if (fallback && fallback.itens.length > 0) {
      results.push(fallback);
    }
  }

  return results;
}

/**
 * Regras de Comparação e Triagem (Seção 4):
 * - Se não existir em `protheus_custos_triagem`: status = 'novo', alteracao_pendente = true.
 * - Se já existir:
 *   * Alteração real de custo se: diferença absoluta > 0.01 OU variação >= 0.5%.
 *   * Alteração real de IPI se: diferença absoluta >= 0.01.
 *   * Se houve alteração: move valores atuais para *_anterior, grava novos em *_atual,
 *     status = 'alterado', alteracao_pendente = true.
 *   * Se não houve alteração: mantém status/custos/pendência e atualiza apenas NF/data/fornecedor.
 */
export function evaluateProtheusTriageStep(params: {
  existing: ExistingProtheusTriageRow | null;
  custoUnitarioNovo: number;
  ipiNovo: number;
}): EvaluatedProtheusTriageUpsert {
  const custoNovo = round4(params.custoUnitarioNovo);
  const ipiNovo = round2(params.ipiNovo);
  const custoFinalNovo = round4(custoNovo * (1 + ipiNovo / 100));

  const existing = params.existing;
  if (!existing) {
    return {
      isNewCode: true,
      hasRelevantChange: false,
      shouldNotifyTelegram: true,
      custoAnterior: null,
      custoAtual: custoNovo,
      ipiAnterior: null,
      ipiAtual: ipiNovo,
      custoFinalAnterior: null,
      custoFinalAtual: custoFinalNovo,
      variacaoCustoPct: null,
      variacaoIpiDiff: null,
      status: "novo",
      alteracaoPendente: true,
    };
  }

  const prevCusto = round4(Number(existing.custo_atual || 0));
  const prevIpi = round2(Number(existing.ipi_atual || 0));
  const prevFinal = round4(Number(existing.custo_final_atual || 0));

  const diffCostAbs = Math.abs(custoNovo - prevCusto);
  const rawCostVarPct =
    prevCusto > 0
      ? ((custoNovo - prevCusto) / prevCusto) * 100
      : custoNovo > 0
      ? 100
      : 0;
  const varCostPct = round2(rawCostVarPct);

  const costChanged =
    diffCostAbs > 0.01 + 1e-9 || Math.abs(rawCostVarPct) >= 0.5 - 1e-9;

  const diffIpi = round2(ipiNovo - prevIpi);
  const ipiChanged = Math.abs(diffIpi) >= 0.01 - 1e-9;

  if (costChanged || ipiChanged) {
    return {
      isNewCode: false,
      hasRelevantChange: true,
      shouldNotifyTelegram: true,
      custoAnterior: prevCusto,
      custoAtual: custoNovo,
      ipiAnterior: prevIpi,
      ipiAtual: ipiNovo,
      custoFinalAnterior: prevFinal,
      custoFinalAtual: custoFinalNovo,
      variacaoCustoPct: varCostPct,
      variacaoIpiDiff: diffIpi,
      status: "alterado",
      alteracaoPendente: true,
    };
  }

  // Sem alteração relevante: preserva valores, status e flag alteracao_pendente atuais
  return {
    isNewCode: false,
    hasRelevantChange: false,
    shouldNotifyTelegram: false,
    custoAnterior: existing.custo_anterior,
    custoAtual: prevCusto,
    ipiAnterior: existing.ipi_anterior,
    ipiAtual: prevIpi,
    custoFinalAnterior: existing.custo_final_anterior,
    custoFinalAtual: prevFinal,
    variacaoCustoPct: existing.variacao_custo_pct,
    variacaoIpiDiff: existing.variacao_ipi_diff,
    status: existing.status,
    alteracaoPendente: existing.alteracao_pendente,
  };
}
