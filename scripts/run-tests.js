const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const repoRoot = path.resolve(__dirname, "..");

if (process.env.REGISTER_TS_HOOK === "1") {
  const Module = require("node:module");
  const webSrc = path.join(repoRoot, "apps", "web", "src");
  const crmTypes = path.join(repoRoot, "packages", "types", "src", "index.ts");
  const originalResolveFilename = Module._resolveFilename;

  Module._resolveFilename = function patchedResolveFilename(request, parent, isMain, options) {
    let rewritten = request;
    if (typeof request === "string") {
      if (request.startsWith("@/")) {
        rewritten = path.join(webSrc, request.slice(2));
      } else if (request === "@crm/types") {
        rewritten = crmTypes;
      }
    }
    return originalResolveFilename.call(this, rewritten, parent, isMain, options);
  };

  require("sucrase/register");
  return;
}

function collectTestFiles(dir, acc = []) {
  if (!fs.existsSync(dir)) return acc;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === ".next" || entry.name === ".git") {
      continue;
    }
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectTestFiles(fullPath, acc);
    } else if (/\.test\.tsx?$/.test(entry.name)) {
      acc.push(fullPath);
    }
  }
  return acc;
}

const cliFilter = process.argv.slice(2);
const allTests = collectTestFiles(path.join(repoRoot, "apps", "web", "src")).sort();
const selectedTests =
  cliFilter.length > 0
    ? allTests.filter((f) => cliFilter.some((pattern) => f.includes(pattern)))
    : allTests;

if (selectedTests.length === 0) {
  console.error("Nenhum arquivo de teste encontrado.");
  process.exit(1);
}

const result = spawnSync(
  process.execPath,
  ["-r", __filename, "--test", ...selectedTests],
  {
    cwd: repoRoot,
    stdio: "inherit",
    env: {
      ...process.env,
      REGISTER_TS_HOOK: "1",
    },
  }
);

process.exit(result.status ?? 1);
