import { createHash } from "node:crypto";
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { extname, join, relative, resolve, sep } from "node:path";

export const SECURITY_BASELINE_VERSION = 1;
export const SECURITY_BASELINE_MARKER_PREFIX = `<!-- litho-security-baseline:v${SECURITY_BASELINE_VERSION} `;

// Vetted CTAN packages permitted in declarative Litho templates.
// Mirrors `VETTED_PACKAGES` in litho-md/litho (`packages/core/validator/validator.py`).
export const VETTED_PACKAGES = Object.freeze(new Set([
  "adjustbox",
  "amscd",
  "amsfonts",
  "amsmath",
  "amssymb",
  "amsthm",
  "array",
  "biblatex",
  "booktabs",
  "caption",
  "cite",
  "colortbl",
  "endnotes",
  "enumitem",
  "etoolbox",
  "fancyhdr",
  "float",
  "fontenc",
  "fontspec",
  "footmisc",
  "geometry",
  "graphicx",
  "hyperref",
  "hyphenat",
  "inputenc",
  "listings",
  "lmodern",
  "longtable",
  "microtype",
  "multirow",
  "natbib",
  "parskip",
  "pgfgantt",
  "ragged2e",
  "rotating",
  "setspace",
  "soul",
  "subcaption",
  "subfigure",
  "tabularx",
  "tcolorbox",
  "tikz",
  "titlesec",
  "titletoc",
  "titling",
  "tocloft",
  "ulem",
  "url",
  "verbatim",
  "vmargin",
  "xcolor",
  "xltabular",
  "xspace",
]));

// Forbidden LaTeX primitives that enable shell escape, arbitrary file I/O, or Lua execution.
const FORBIDDEN_TEX_PATTERNS = Object.freeze([
  {
    code: "SEC_WRITE18",
    regex: /\\(?:immediate\s*)?\\?write\s*18\b/,
    message: "Shell escape via \\write18 is forbidden.",
  },
  {
    code: "SEC_SHELL_ESCAPE",
    regex: /\\ShellEscape\b/,
    message: "\\ShellEscape is forbidden.",
  },
  {
    code: "SEC_PIPE_INPUT",
    regex: /\\(?:input|include)\s*\{\s*\|/,
    message: "Piped command execution in \\input / \\include is forbidden.",
  },
  {
    code: "SEC_FILE_IO",
    regex: /\\(?:openin|openout|newwrite|newread)\b/,
    message: "Arbitrary TeX file I/O primitives are forbidden.",
  },
  {
    code: "SEC_LUA",
    regex: /\\(?:directlua|latelua)\b/,
    message: "Arbitrary Lua execution in templates is forbidden.",
  },
  {
    code: "SEC_CATCODE",
    regex: /\\catcode\b/,
    message: "Dynamic \\catcode mutation is forbidden in declarative templates.",
  },
]);

const TEX_EXTENSIONS = new Set([".tex", ".sty", ".cls"]);

// Non-declarative scripts/executables require manual maintainer inspection.
const REVIEW_REQUIRED_EXTENSIONS = new Set([
  ".sh",
  ".bash",
  ".zsh",
  ".fish",
  ".py",
  ".rb",
  ".pl",
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".ps1",
  ".bat",
  ".cmd",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".wasm",
]);

const USEPACKAGE_RE = /\\usepackage(?:\[[^\]]*\])?\{([^}]+)\}/g;

/**
 * Strip unescaped LaTeX comments (`% ...`) from a single line.
 */
export function stripTexComment(line) {
  for (let i = 0; i < line.length; i += 1) {
    if (line[i] === "%") {
      // Count consecutive preceding backslashes; even count means unescaped `%`.
      let backslashes = 0;
      for (let j = i - 1; j >= 0 && line[j] === "\\"; j -= 1) {
        backslashes += 1;
      }
      if (backslashes % 2 === 0) {
        return line.slice(0, i);
      }
    }
  }
  return line;
}

/**
 * Extract unique `\usepackage{...}` names from LaTeX source (ignoring comments).
 */
export function extractTexPackages(source) {
  const packages = [];
  const seen = new Set();
  for (const line of String(source || "").split(/\r?\n/)) {
    const codePart = stripTexComment(line);
    for (const match of codePart.matchAll(USEPACKAGE_RE)) {
      for (const rawPkg of match[1].split(",")) {
        const pkg = rawPkg.trim();
        if (pkg && !seen.has(pkg)) {
          seen.add(pkg);
          packages.push(pkg);
        }
      }
    }
  }
  return packages;
}

/**
 * Statically scan LaTeX source text for forbidden primitives and unvetted packages.
 */
export function scanTexSecurity(source, sourceName = "template.tex") {
  const findings = [];
  const lines = String(source || "").split(/\r?\n/);

  for (let idx = 0; idx < lines.length; idx += 1) {
    const lineNo = idx + 1;
    const codePart = stripTexComment(lines[idx]);

    for (const rule of FORBIDDEN_TEX_PATTERNS) {
      const match = rule.regex.exec(codePart);
      if (match) {
        findings.push({
          severity: "error",
          code: rule.code,
          message: rule.message,
          file: sourceName,
          line: lineNo,
          column: match.index + 1,
        });
      }
    }

    for (const match of codePart.matchAll(USEPACKAGE_RE)) {
      for (const rawPkg of match[1].split(",")) {
        const pkg = rawPkg.trim();
        if (pkg && !VETTED_PACKAGES.has(pkg)) {
          findings.push({
            severity: "error",
            code: "SEC_UNVETTED_PACKAGE",
            message: `LaTeX package '${pkg}' is not in the vetted package allowlist.`,
            file: sourceName,
            line: lineNo,
            column: (match.index ?? 0) + 1,
          });
        }
      }
    }
  }

  return findings;
}

async function walkRepositoryFiles(rootDir) {
  const rootReal = await realpath(rootDir);
  const files = [];
  const findings = [];

  async function visit(currentDir) {
    const entries = await readdir(currentDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (entry.name === ".git") continue;
      const fullPath = join(currentDir, entry.name);
      const relPosix = relative(rootDir, fullPath).split(sep).join("/");
      const stat = await lstat(fullPath);

      if (stat.isSymbolicLink()) {
        findings.push({
          severity: "error",
          code: "SEC_SYMLINK_FORBIDDEN",
          message: `Symbolic links are not permitted in submitted template repositories (${relPosix}).`,
          file: relPosix,
          line: null,
          column: null,
        });
        continue;
      }

      if (stat.isDirectory()) {
        await visit(fullPath);
      } else if (stat.isFile()) {
        const resolved = await realpath(fullPath);
        if (resolved !== rootReal && !resolved.startsWith(`${rootReal}${sep}`)) {
          findings.push({
            severity: "error",
            code: "SEC_PATH_TRAVERSAL",
            message: `File resolves outside repository root (${relPosix}).`,
            file: relPosix,
            line: null,
            column: null,
          });
          continue;
        }
        files.push({ fullPath, relPosix });
      }
    }
  }

  await visit(resolve(rootDir));
  return { files, findings };
}

/**
 * Run the full static security baseline scan over an extracted template directory.
 */
export async function runSecurityBaseline(templateDir, { schemaRaw = null, schemaPath = "schema.json" } = {}) {
  const scannedAt = new Date().toISOString();
  const { files, findings } = await walkRepositoryFiles(templateDir);
  const evidenceHash = createHash("sha256");

  let scannedTexFiles = 0;

  for (const { fullPath, relPosix } of files) {
    const bytes = await readFile(fullPath);
    const fileSha = createHash("sha256").update(bytes).digest("hex");
    evidenceHash.update(`${relPosix}\0${fileSha}\n`);

    const ext = extname(relPosix).toLowerCase();
    if (TEX_EXTENSIONS.has(ext)) {
      scannedTexFiles += 1;
      const text = bytes.toString("utf8");
      findings.push(...scanTexSecurity(text, relPosix));
    } else if (REVIEW_REQUIRED_EXTENSIONS.has(ext)) {
      findings.push({
        severity: "warning",
        code: "SEC_SCRIPT_OR_BINARY",
        message: `Non-declarative script or binary file (${relPosix}) requires manual maintainer review.`,
        file: relPosix,
        line: null,
        column: null,
      });
    }
  }

  if (schemaRaw && typeof schemaRaw === "object") {
    if (Array.isArray(schemaRaw.packages)) {
      for (const pkg of schemaRaw.packages) {
        if (typeof pkg === "string" && !VETTED_PACKAGES.has(pkg)) {
          findings.push({
            severity: "error",
            code: "SEC_UNVETTED_PACKAGE",
            message: `Declared package '${pkg}' in ${schemaPath} is not in the vetted package allowlist.`,
            file: schemaPath,
            line: null,
            column: null,
          });
        }
      }
    }

    if (schemaRaw.shortcodes && typeof schemaRaw.shortcodes === "object") {
      for (const [scName, scDef] of Object.entries(schemaRaw.shortcodes)) {
        if (scDef && typeof scDef.latex_template === "string") {
          findings.push(
            ...scanTexSecurity(scDef.latex_template, `${schemaPath}#shortcodes.${scName}`),
          );
        }
      }
    }

    if (schemaRaw.fields && typeof schemaRaw.fields === "object") {
      for (const [fName, fDef] of Object.entries(schemaRaw.fields)) {
        if (!fDef || typeof fDef !== "object") continue;
        if (typeof fDef.item_template === "string") {
          findings.push(
            ...scanTexSecurity(fDef.item_template, `${schemaPath}#fields.${fName}.item_template`),
          );
        }
        if (typeof fDef.separator === "string") {
          findings.push(
            ...scanTexSecurity(fDef.separator, `${schemaPath}#fields.${fName}.separator`),
          );
        }
      }
    }
  }

  const blockingFindings = findings.filter((f) => f.severity === "error");
  const reviewFindings = findings.filter((f) => f.severity === "warning");

  let outcome = "passed";
  if (blockingFindings.length > 0) {
    outcome = "needs-fixes";
  } else if (reviewFindings.length > 0) {
    outcome = "review-required";
  }

  return {
    baselineVersion: SECURITY_BASELINE_VERSION,
    outcome,
    scannedAt,
    scannedFiles: files.length,
    scannedTexFiles,
    evidenceSha256: evidenceHash.digest("hex"),
    blockingFindings,
    reviewFindings,
    findings,
  };
}

export function formatSecurityBaselineReport(result, { repo, templateId, commit }) {
  const metadata = {
    repo,
    templateId,
    commit,
    baselineVersion: result.baselineVersion,
    outcome: result.outcome,
    evidenceSha256: result.evidenceSha256,
    scannedAt: result.scannedAt,
  };

  const marker = `${SECURITY_BASELINE_MARKER_PREFIX}${JSON.stringify(metadata)} -->`;
  const statusLabel = result.outcome === "passed"
    ? "Passed"
    : result.outcome === "review-required"
      ? "Review required"
      : "Needs fixes (blocking)";

  const lines = [
    marker,
    `## Automated Security Baseline — ${statusLabel}`,
    "",
    `- **Template ID:** \`${templateId}\``,
    `- **Repository:** \`${repo}\``,
    `- **Reviewed commit:** \`${commit}\``,
    `- **Files scanned:** ${result.scannedFiles} (${result.scannedTexFiles} TeX/Sty/Cls file(s))`,
    `- **Evidence SHA-256:** \`${result.evidenceSha256}\``,
    "",
  ];

  if (result.blockingFindings.length > 0) {
    lines.push("### Blocking findings", "");
    for (const f of result.blockingFindings) {
      const loc = f.line ? `${f.file}:${f.line}` : f.file;
      lines.push(`- \`${f.code}\` (\`${loc}\`): ${f.message}`);
    }
    lines.push("", "Resolve all blocking findings, push a new commit, and edit the issue to re-run validation.");
  } else if (result.reviewFindings.length > 0) {
    lines.push("### Review-required findings", "");
    for (const f of result.reviewFindings) {
      lines.push(`- \`${f.code}\` (\`${f.file}\`): ${f.message}`);
    }
    lines.push("", "A maintainer must inspect these items before applying `approved-and-verified`.");
  } else {
    lines.push("No forbidden LaTeX primitives, unvetted CTAN packages, path escapes, or unexpected executables were detected at this commit.");
    lines.push("", "Ready for maintainer review (`approved-and-verified`).");
  }

  return `${lines.join("\n")}\n`;
}

export function parseSecurityBaselineComment(body) {
  const text = String(body || "");
  const start = text.indexOf(SECURITY_BASELINE_MARKER_PREFIX);
  if (start === -1) return null;
  const end = text.indexOf(" -->", start + SECURITY_BASELINE_MARKER_PREFIX.length);
  if (end === -1) return null;
  const rawJson = text.slice(start + SECURITY_BASELINE_MARKER_PREFIX.length, end).trim();
  try {
    const parsed = JSON.parse(rawJson);
    if (
      !parsed
      || typeof parsed !== "object"
      || typeof parsed.repo !== "string"
      || typeof parsed.templateId !== "string"
      || !/^[0-9a-f]{40}$/.test(parsed.commit || "")
      || !["passed", "review-required", "needs-fixes"].includes(parsed.outcome)
      || !/^[0-9a-f]{64}$/.test(parsed.evidenceSha256 || "")
      || typeof parsed.scannedAt !== "string"
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}
