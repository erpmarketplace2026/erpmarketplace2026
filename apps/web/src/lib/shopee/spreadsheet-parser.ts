import zlib from "node:zlib";

export interface ParsedSpreadsheet {
  headers: string[];
  rows: Array<Record<string, string>>;
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&amp;/g, "&");
}

function columnLettersToIndex(letters: string): number {
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return Math.max(0, idx - 1);
}

/**
 * Extrai entradas de um arquivo ZIP (.xlsx) em memória usando `node:zlib` nativo (zero dependências externas).
 */
function extractZipTextEntries(buffer: Buffer): Map<string, string> {
  const entries = new Map<string, string>();
  let eocdOffset = -1;

  const minSearch = Math.max(0, buffer.length - 65557);
  for (let i = buffer.length - 22; i >= minSearch; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error("Arquivo .xlsx inválido (diretório ZIP central não encontrado).");
  }

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  let cdOffset = buffer.readUInt32LE(eocdOffset + 16);

  for (let n = 0; n < totalEntries && cdOffset + 46 <= buffer.length; n++) {
    if (buffer.readUInt32LE(cdOffset) !== 0x02014b50) break;

    const compressionMethod = buffer.readUInt16LE(cdOffset + 10);
    const compressedSize = buffer.readUInt32LE(cdOffset + 20);
    const fileNameLen = buffer.readUInt16LE(cdOffset + 28);
    const extraLen = buffer.readUInt16LE(cdOffset + 30);
    const commentLen = buffer.readUInt16LE(cdOffset + 32);
    const localHeaderOffset = buffer.readUInt32LE(cdOffset + 42);

    const fileName = buffer
      .subarray(cdOffset + 46, cdOffset + 46 + fileNameLen)
      .toString("utf8");

    if (
      fileName.startsWith("xl/sharedStrings.xml") ||
      fileName.startsWith("xl/worksheets/sheet")
    ) {
      if (
        localHeaderOffset + 30 <= buffer.length &&
        buffer.readUInt32LE(localHeaderOffset) === 0x04034b50
      ) {
        const localNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
        const localExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
        const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
        const rawSlice = buffer.subarray(dataStart, dataStart + compressedSize);

        if (compressionMethod === 0) {
          entries.set(fileName, rawSlice.toString("utf8"));
        } else if (compressionMethod === 8) {
          const inflated = zlib.inflateRawSync(rawSlice);
          entries.set(fileName, inflated.toString("utf8"));
        }
      }
    }

    cdOffset += 46 + fileNameLen + extraLen + commentLen;
  }

  return entries;
}

function parseXlsxBuffer(buffer: Buffer): string[][] {
  const zipEntries = extractZipTextEntries(buffer);

  const sharedStrings: string[] = [];
  const sharedXml = zipEntries.get("xl/sharedStrings.xml");
  if (sharedXml) {
    const siMatches = sharedXml.match(/<si[\s>][\s\S]*?<\/si>/g) ?? [];
    for (const si of siMatches) {
      const tParts = Array.from(si.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)).map((m) =>
        decodeXmlEntities(m[1])
      );
      sharedStrings.push(tParts.join(""));
    }
  }

  const sheetKey = Array.from(zipEntries.keys())
    .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
    .sort()[0];

  if (!sheetKey) {
    throw new Error("Nenhuma aba de dados encontrada na planilha .xlsx.");
  }

  const sheetXml = zipEntries.get(sheetKey) || "";
  const matrix: string[][] = [];
  const rowMatches = sheetXml.match(/<row[\s>][\s\S]*?<\/row>/g) ?? [];

  for (const rowXml of rowMatches) {
    const cells: string[] = [];
    const cellRegex = /<c\b([^>]*)>([\s\S]*?)<\/c>/g;
    let cellMatch: RegExpExecArray | null;

    while ((cellMatch = cellRegex.exec(rowXml)) !== null) {
      const attrs = cellMatch[1];
      const inner = cellMatch[2];
      const refMatch = attrs.match(/\br="([A-Z]+)\d+"/);
      const typeMatch = attrs.match(/\bt="([^"]+)"/);
      const colIdx = refMatch ? columnLettersToIndex(refMatch[1]) : cells.length;
      const cellType = typeMatch ? typeMatch[1] : "";

      let val = "";
      if (cellType === "inlineStr") {
        const tParts = Array.from(inner.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)).map((m) =>
          decodeXmlEntities(m[1])
        );
        val = tParts.join("");
      } else {
        const vMatch = inner.match(/<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/);
        const rawV = vMatch ? decodeXmlEntities(vMatch[1]) : "";
        if (cellType === "s") {
          const sIdx = Number(rawV);
          val = Number.isFinite(sIdx) && sharedStrings[sIdx] !== undefined ? sharedStrings[sIdx] : rawV;
        } else {
          val = rawV;
        }
      }

      while (cells.length <= colIdx) cells.push("");
      cells[colIdx] = val.trim();
    }

    if (cells.some((c) => c.length > 0)) {
      matrix.push(cells);
    }
  }

  return matrix;
}

function detectDelimiter(sampleLine: string): string {
  const counts = {
    "\t": (sampleLine.match(/\t/g) ?? []).length,
    ";": (sampleLine.match(/;/g) ?? []).length,
    ",": (sampleLine.match(/,/g) ?? []).length,
  };
  if (counts["\t"] >= counts[";"] && counts["\t"] >= counts[","] && counts["\t"] > 0) {
    return "\t";
  }
  if (counts[";"] >= counts[","] && counts[";"] > 0) {
    return ";";
  }
  return ",";
}

function parseDelimitedText(rawText: string): string[][] {
  const cleaned = rawText.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const firstNonEmpty = cleaned
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  if (!firstNonEmpty) return [];

  const delimiter = detectDelimiter(firstNonEmpty);
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = "";
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inQuotes) {
      if (ch === '"') {
        if (cleaned[i + 1] === '"') {
          currentField += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      currentRow.push(currentField.trim());
      currentField = "";
    } else if (ch === "\n") {
      currentRow.push(currentField.trim());
      if (currentRow.some((c) => c.length > 0)) {
        rows.push(currentRow);
      }
      currentRow = [];
      currentField = "";
    } else {
      currentField += ch;
    }
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField.trim());
    if (currentRow.some((c) => c.length > 0)) {
      rows.push(currentRow);
    }
  }

  return rows;
}

export function normalizeHeaderKey(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

/**
 * Faz o parse universal de planilhas exportadas da Central do Vendedor Shopee (.xlsx, .csv, .tsv),
 * localizando automaticamente a linha real de cabeçalho mesmo quando há linhas descritivas no topo.
 */
export function parseSpreadsheetBuffer(buffer: Buffer, fileName = ""): ParsedSpreadsheet {
  const isZipXlsx =
    (buffer.length >= 4 && buffer.readUInt32LE(0) === 0x04034b50) ||
    fileName.toLowerCase().endsWith(".xlsx");

  let matrix: string[][];
  if (isZipXlsx) {
    matrix = parseXlsxBuffer(buffer);
  } else {
    // Suporta UTF-16LE (alguns relatórios exportados pelo Excel) ou UTF-8
    const isUtf16Le = buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe;
    const text = isUtf16Le ? buffer.subarray(2).toString("utf16le") : buffer.toString("utf8");
    matrix = parseDelimitedText(text);
  }

  if (matrix.length === 0) {
    return { headers: [], rows: [] };
  }

  // Relatórios Shopee de Produtos às vezes trazem 1 a 3 linhas de metadados/explicação antes ou depois do cabeçalho
  let headerRowIdx = 0;
  for (let i = 0; i < Math.min(8, matrix.length); i++) {
    const normalizedCols = matrix[i].map(normalizeHeaderKey).filter(Boolean);
    const looksLikeShopeeHeader = normalizedCols.some((c) =>
      [
        "id_do_pedido",
        "order_id",
        "order_sn",
        "id_do_produto",
        "item_id",
        "ps_product_id",
        "nome_do_produto",
        "product_name",
      ].includes(c)
    );
    if (looksLikeShopeeHeader) {
      headerRowIdx = i;
      break;
    }
  }

  const rawHeaders = matrix[headerRowIdx];
  const normalizedHeaders = rawHeaders.map((h, idx) => normalizeHeaderKey(h) || `col_${idx}`);

  const dataRows: Array<Record<string, string>> = [];
  for (let r = headerRowIdx + 1; r < matrix.length; r++) {
    const rowArr = matrix[r];
    // Pula linhas auxiliares de instrução da Shopee Mass Update (ex: "et_title_..." ou "Obrigatório")
    const firstCellNorm = normalizeHeaderKey(rowArr[0] || "");
    if (
      firstCellNorm.startsWith("et_title_") ||
      firstCellNorm === "obrigatorio" ||
      firstCellNorm === "mandatory" ||
      firstCellNorm === "sales_info"
    ) {
      continue;
    }

    const record: Record<string, string> = {};
    let nonEmpty = 0;
    for (let c = 0; c < normalizedHeaders.length; c++) {
      const val = (rowArr[c] ?? "").trim();
      if (val !== "") nonEmpty++;
      record[normalizedHeaders[c]] = val;
    }
    if (nonEmpty >= 2) {
      dataRows.push(record);
    }
  }

  return {
    headers: normalizedHeaders,
    rows: dataRows,
  };
}

export function parseLocalizedCurrency(raw?: string | number | null): number {
  if (raw === null || raw === undefined) return 0;
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : 0;

  let cleaned = String(raw)
    .replace(/[R$\s]/gi, "")
    .trim();
  if (!cleaned || cleaned === "-" || cleaned === "--") return 0;

  // Se tiver vírgula e ponto (ex: 1.234,56 vs 1,234.56)
  const lastComma = cleaned.lastIndexOf(",");
  const lastDot = cleaned.lastIndexOf(".");

  if (lastComma > lastDot) {
    cleaned = cleaned.replace(/\./g, "").replace(",", ".");
  } else if (lastDot > lastComma && lastComma >= 0) {
    cleaned = cleaned.replace(/,/g, "");
  }

  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? Math.round((parsed + Number.EPSILON) * 100) / 100 : 0;
}

export function parseShopeeReportDate(raw?: string | null): string | null {
  if (!raw) return null;
  const s = raw.trim();
  if (!s || s === "-" || s === "--") return null;

  // Formato ISO / YYYY-MM-DD HH:mm(:ss) (fuso Brasília -03:00 nos relatórios Shopee BR)
  const isoMatch = s.match(
    /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/
  );
  if (isoMatch) {
    const [, y, m, d, hh = "12", mm = "00", ss = "00"] = isoMatch;
    return `${y}-${m}-${d}T${hh}:${mm}:${ss}.000-03:00`;
  }

  // Formato BR DD/MM/YYYY HH:mm(:ss)
  const brMatch = s.match(
    /^(\d{2})\/(\d{2})\/(\d{4})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/
  );
  if (brMatch) {
    const [, d, m, y, hh = "12", mm = "00", ss = "00"] = brMatch;
    return `${y}-${m}-${d}T${hh}:${mm}:${ss}.000-03:00`;
  }

  const ms = Date.parse(s);
  if (!Number.isNaN(ms)) {
    return new Date(ms).toISOString();
  }
  return null;
}
