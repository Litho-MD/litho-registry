import { access, readdir, readFile, realpath, stat } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { extractTexPackages } from "./security-baseline.mjs";

const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const SCHEMA_PATH_RE = /^(?!\/)(?!.*\.\.).+\.json$/;
const PACKAGE_NAME_RE = /^[a-zA-Z0-9_-]+$/;

const MANIFEST_ALLOWED_KEYS = new Set(["$schema", "name", "version", "description", "schema"]);
const SCHEMA_ALLOWED_KEYS = new Set(["$schema", "fields", "shortcodes", "packages"]);
const FIELD_ALLOWED_KEYS = new Set([
  "type",
  "required",
  "default",
  "enum",
  "pattern",
  "description",
  "item_template",
  "separator",
]);
const FIELD_TYPES = new Set(["string", "number", "boolean", "array", "object", "asset"]);
const SHORTCODE_ALLOWED_KEYS = new Set(["kind", "description", "params", "latex_template"]);
const PARAM_ALLOWED_KEYS = new Set(["type", "required", "default", "enum", "description"]);
const PARAM_TYPES = new Set(["string", "number", "boolean", "asset"]);

const PREVIEW_EXTENSIONS = ["png", "jpg", "jpeg", "webp"];
const MAX_PREVIEW_FRAMES = 6;
const MAX_PREVIEW_BYTES = 10 * 1024 * 1024;
const README_RE = /^readme(?:\.md|\.markdown|\.txt)?$/i;
const LICENSE_RE = /^(?:license|licence|copying)(?:\.md|\.txt)?$/i;

/**
 * Ordered preview filenames: page 1 stays at `preview.*`; extras are
 * `preview-2.*`, `preview-3.*`, ... so existing repositories keep working.
 */
function previewCandidates() {
  const candidates = PREVIEW_EXTENSIONS.map((ext) => `preview.${ext}`);
  for (let page = 2; page <= MAX_PREVIEW_FRAMES; page += 1) {
    for (const ext of PREVIEW_EXTENSIONS) {
      candidates.push(`preview-${page}.${ext}`);
    }
  }
  return candidates;
}

async function isFile(filePath) {
  try {
    const s = await stat(filePath);
    return s.isFile();
  } catch {
    return false;
  }
}

async function resolveInsideRoot(rootDir, relPath) {
  const rootReal = await realpath(rootDir);
  const candidate = resolve(rootReal, relPath);
  if (candidate !== rootReal && !candidate.startsWith(`${rootReal}${sep}`)) {
    return null;
  }
  try {
    await access(candidate);
    const targetReal = await realpath(candidate);
    if (targetReal !== rootReal && !targetReal.startsWith(`${rootReal}${sep}`)) {
      return null;
    }
    return targetReal;
  } catch {
    return candidate;
  }
}

export function validateManifestObject(raw) {
  const errors = [];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return ["manifest.json must be a JSON object."];
  }

  for (const key of Object.keys(raw)) {
    if (!MANIFEST_ALLOWED_KEYS.has(key)) {
      errors.push(`manifest.json contains unsupported property "${key}".`);
    }
  }

  if (raw.$schema !== undefined && typeof raw.$schema !== "string") {
    errors.push('manifest.json "$schema" must be a string.');
  }

  if (typeof raw.name !== "string" || raw.name.trim().length < 2 || raw.name.length > 160) {
    errors.push('manifest.json "name" is required and must be a string between 2 and 160 characters.');
  }

  if (typeof raw.version !== "string" || !SEMVER_RE.test(raw.version)) {
    errors.push('manifest.json "version" is required and must be a valid semantic version (e.g. "1.0.0").');
  }

  if (typeof raw.description !== "string" || raw.description.length > 1000) {
    errors.push('manifest.json "description" is required and must be a string of at most 1000 characters.');
  }

  if (raw.schema !== undefined) {
    if (typeof raw.schema !== "string" || !SCHEMA_PATH_RE.test(raw.schema)) {
      errors.push('manifest.json "schema" must be a relative .json path without ".." or leading "/".');
    }
  }

  return errors;
}

export function validateSchemaObject(raw, schemaPath = "schema.json") {
  const errors = [];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return [`${schemaPath} must be a JSON object.`];
  }

  for (const key of Object.keys(raw)) {
    if (!SCHEMA_ALLOWED_KEYS.has(key)) {
      errors.push(`${schemaPath} contains unsupported property "${key}".`);
    }
  }

  if (raw.$schema !== undefined && typeof raw.$schema !== "string") {
    errors.push(`${schemaPath} "$schema" must be a string.`);
  }

  if (raw.fields !== undefined) {
    if (!raw.fields || typeof raw.fields !== "object" || Array.isArray(raw.fields)) {
      errors.push(`${schemaPath} "fields" must be an object.`);
    } else {
      for (const [fname, fdef] of Object.entries(raw.fields)) {
        if (!fdef || typeof fdef !== "object" || Array.isArray(fdef)) {
          errors.push(`${schemaPath} fields.${fname} must be an object.`);
          continue;
        }
        for (const k of Object.keys(fdef)) {
          if (!FIELD_ALLOWED_KEYS.has(k)) {
            errors.push(`${schemaPath} fields.${fname} contains unsupported property "${k}".`);
          }
        }
        if (fdef.type !== undefined && !FIELD_TYPES.has(fdef.type)) {
          errors.push(`${schemaPath} fields.${fname}.type must be one of: ${[...FIELD_TYPES].join(", ")}.`);
        }
        if (fdef.required !== undefined && typeof fdef.required !== "boolean") {
          errors.push(`${schemaPath} fields.${fname}.required must be a boolean.`);
        }
        if (fdef.enum !== undefined && (!Array.isArray(fdef.enum) || fdef.enum.length < 1)) {
          errors.push(`${schemaPath} fields.${fname}.enum must be a non-empty array.`);
        }
        if (fdef.pattern !== undefined && typeof fdef.pattern !== "string") {
          errors.push(`${schemaPath} fields.${fname}.pattern must be a string.`);
        }
        if (fdef.description !== undefined && typeof fdef.description !== "string") {
          errors.push(`${schemaPath} fields.${fname}.description must be a string.`);
        }
        if (fdef.item_template !== undefined && typeof fdef.item_template !== "string") {
          errors.push(`${schemaPath} fields.${fname}.item_template must be a string.`);
        }
        if (fdef.separator !== undefined && typeof fdef.separator !== "string") {
          errors.push(`${schemaPath} fields.${fname}.separator must be a string.`);
        }
      }
    }
  }

  if (raw.shortcodes !== undefined) {
    if (!raw.shortcodes || typeof raw.shortcodes !== "object" || Array.isArray(raw.shortcodes)) {
      errors.push(`${schemaPath} "shortcodes" must be an object.`);
    } else {
      for (const [sname, sdef] of Object.entries(raw.shortcodes)) {
        if (!sdef || typeof sdef !== "object" || Array.isArray(sdef)) {
          errors.push(`${schemaPath} shortcodes.${sname} must be an object.`);
          continue;
        }
        for (const k of Object.keys(sdef)) {
          if (!SHORTCODE_ALLOWED_KEYS.has(k)) {
            errors.push(`${schemaPath} shortcodes.${sname} contains unsupported property "${k}".`);
          }
        }
        if (typeof sdef.latex_template !== "string" || sdef.latex_template.length < 1) {
          errors.push(`${schemaPath} shortcodes.${sname}.latex_template is required and must be a non-empty string.`);
        }
        if (sdef.kind !== undefined && sdef.kind !== "block" && sdef.kind !== "inline") {
          errors.push(`${schemaPath} shortcodes.${sname}.kind must be "block" or "inline".`);
        }
        if (sdef.description !== undefined && typeof sdef.description !== "string") {
          errors.push(`${schemaPath} shortcodes.${sname}.description must be a string.`);
        }
        if (sdef.params !== undefined) {
          if (!sdef.params || typeof sdef.params !== "object" || Array.isArray(sdef.params)) {
            errors.push(`${schemaPath} shortcodes.${sname}.params must be an object.`);
          } else {
            for (const [pname, pdef] of Object.entries(sdef.params)) {
              if (!pdef || typeof pdef !== "object" || Array.isArray(pdef)) {
                errors.push(`${schemaPath} shortcodes.${sname}.params.${pname} must be an object.`);
                continue;
              }
              for (const pk of Object.keys(pdef)) {
                if (!PARAM_ALLOWED_KEYS.has(pk)) {
                  errors.push(`${schemaPath} shortcodes.${sname}.params.${pname} contains unsupported property "${pk}".`);
                }
              }
              if (pdef.type !== undefined && !PARAM_TYPES.has(pdef.type)) {
                errors.push(`${schemaPath} shortcodes.${sname}.params.${pname}.type must be one of: ${[...PARAM_TYPES].join(", ")}.`);
              }
              if (pdef.required !== undefined && typeof pdef.required !== "boolean") {
                errors.push(`${schemaPath} shortcodes.${sname}.params.${pname}.required must be a boolean.`);
              }
              if (pdef.enum !== undefined && (!Array.isArray(pdef.enum) || pdef.enum.length < 1)) {
                errors.push(`${schemaPath} shortcodes.${sname}.params.${pname}.enum must be a non-empty array.`);
              }
              if (pdef.description !== undefined && typeof pdef.description !== "string") {
                errors.push(`${schemaPath} shortcodes.${sname}.params.${pname}.description must be a string.`);
              }
            }
          }
        }
      }
    }
  }

  if (raw.packages !== undefined) {
    if (!Array.isArray(raw.packages)) {
      errors.push(`${schemaPath} "packages" must be an array of strings.`);
    } else {
      const seen = new Set();
      for (const pkg of raw.packages) {
        if (typeof pkg !== "string" || !PACKAGE_NAME_RE.test(pkg)) {
          errors.push(`${schemaPath} "packages" entry "${pkg}" must match ^[a-zA-Z0-9_-]+$.`);
        } else if (seen.has(pkg)) {
          errors.push(`${schemaPath} "packages" contains duplicate entry "${pkg}".`);
        } else {
          seen.add(pkg);
        }
      }
    }
  }

  return errors;
}

function isValidImageBuffer(buf, filename) {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".png")) {
    return buf.length >= 8
      && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
      && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a;
  }
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) {
    return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (lower.endsWith(".webp")) {
    return buf.length >= 12
      && buf.subarray(0, 4).toString("ascii") === "RIFF"
      && buf.subarray(8, 12).toString("ascii") === "WEBP";
  }
  return false;
}

/**
 * Validate a Litho template package directory against Litho manifest, schema, layout, and listing rules.
 */
export async function validateTemplateDirectory(
  templateDir,
  {
    requireReadme = true,
    requireLicense = true,
    repoLicense = null,
  } = {},
) {
  const errors = [];
  const warnings = [];

  const rootEntries = await readdir(templateDir);

  // 1. manifest.json
  const manifestPath = join(templateDir, "manifest.json");
  let manifestRaw = null;
  if (!(await isFile(manifestPath))) {
    errors.push("Missing required file: manifest.json.");
  } else {
    try {
      manifestRaw = JSON.parse(await readFile(manifestPath, "utf8"));
      errors.push(...validateManifestObject(manifestRaw));
    } catch (err) {
      errors.push(`manifest.json is not valid JSON: ${err.message}`);
    }
  }

  // 2. Entrypoint (`template/main.tex` or `main.tex`)
  let entrypoint = null;
  let entrypointSource = "";
  if (await isFile(join(templateDir, "template", "main.tex"))) {
    entrypoint = "template/main.tex";
  } else if (await isFile(join(templateDir, "main.tex"))) {
    entrypoint = "main.tex";
  } else {
    errors.push('Missing LaTeX entrypoint: expected "template/main.tex" or "main.tex".');
  }

  if (entrypoint) {
    const resolvedEntry = await resolveInsideRoot(templateDir, entrypoint);
    if (!resolvedEntry) {
      errors.push(`Entrypoint "${entrypoint}" escapes template root.`);
    } else {
      entrypointSource = await readFile(resolvedEntry, "utf8");
      if (!entrypointSource.includes("{{body}}")) {
        errors.push(`Template entrypoint "${entrypoint}" must contain a "{{body}}" placeholder.`);
      }
    }
  }

  // 3. Optional or explicit schema.json
  const explicitSchema = Boolean(manifestRaw && typeof manifestRaw.schema === "string");
  const schemaRel = explicitSchema ? manifestRaw.schema : "schema.json";
  let schemaPath = null;
  let schemaRaw = null;

  const resolvedSchema = await resolveInsideRoot(templateDir, schemaRel);
  if (!resolvedSchema) {
    errors.push(`Schema path "${schemaRel}" escapes template root.`);
  } else if (await isFile(resolvedSchema)) {
    schemaPath = schemaRel;
    try {
      schemaRaw = JSON.parse(await readFile(resolvedSchema, "utf8"));
      errors.push(...validateSchemaObject(schemaRaw, schemaRel));
    } catch (err) {
      errors.push(`${schemaRel} is not valid JSON: ${err.message}`);
    }
  } else if (explicitSchema) {
    errors.push(`Manifest declares schema "${schemaRel}", but that file does not exist.`);
  }

  // 4. README
  const readmeFile = rootEntries.find((name) => README_RE.test(name));
  if (requireReadme) {
    if (!readmeFile || !(await isFile(join(templateDir, readmeFile)))) {
      errors.push("Missing required README.md at repository root.");
    } else {
      const readmeText = await readFile(join(templateDir, readmeFile), "utf8");
      if (!readmeText.trim()) {
        errors.push(`${readmeFile} must not be empty.`);
      }
    }
  }

  // 5. LICENSE
  const licenseFile = rootEntries.find((name) => LICENSE_RE.test(name));
  const hasLicenseFile = Boolean(licenseFile && (await isFile(join(templateDir, licenseFile))));
  let resolvedLicense = repoLicense || null;
  if (requireLicense && !hasLicenseFile && !resolvedLicense) {
    errors.push("Missing required LICENSE file at repository root (or GitHub-detected repository license).");
  }
  if (!resolvedLicense && hasLicenseFile) {
    resolvedLicense = "Custom";
  }

  // 6. Preview images (optional, validated if present)
  const previewFiles = [];
  for (const candidate of previewCandidates()) {
    const candidatePath = join(templateDir, candidate);
    if (!(await isFile(candidatePath))) continue;

    const buf = await readFile(candidatePath);
    if (buf.byteLength > MAX_PREVIEW_BYTES) {
      errors.push(`${candidate} exceeds the ${MAX_PREVIEW_BYTES / (1024 * 1024)} MB preview size limit.`);
    } else if (!isValidImageBuffer(buf, candidate)) {
      errors.push(`${candidate} is not a valid image matching its file extension.`);
    } else {
      previewFiles.push(candidate);
    }
  }

  const overflowingPreviews = rootEntries.filter((name) => {
    const match = /^preview-(\d+)\.(png|jpe?g|webp)$/i.exec(name);
    return match && Number(match[1]) > MAX_PREVIEW_FRAMES;
  });
  if (overflowingPreviews.length > 0) {
    warnings.push(
      `Only the first ${MAX_PREVIEW_FRAMES} preview frames are listed; extra files (${overflowingPreviews.join(", ")}) are ignored.`,
    );
  }

  const previewFile = previewFiles[0] ?? null;
  if (!previewFile) {
    warnings.push("No root preview image (preview.png) found; adding one is recommended for marketplace listings.");
  }

  // 7. Extract packages, fields, shortcodes
  const packageSet = new Set(extractTexPackages(entrypointSource));
  if (schemaRaw && Array.isArray(schemaRaw.packages)) {
    for (const pkg of schemaRaw.packages) {
      if (typeof pkg === "string") packageSet.add(pkg);
    }
  }

  const fields = schemaRaw?.fields && typeof schemaRaw.fields === "object"
    ? Object.keys(schemaRaw.fields).sort()
    : [];
  const shortcodes = schemaRaw?.shortcodes && typeof schemaRaw.shortcodes === "object"
    ? Object.keys(schemaRaw.shortcodes).sort()
    : [];

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    manifest: manifestRaw,
    schemaRaw,
    metadata: {
      name: manifestRaw?.name?.trim() || "",
      version: manifestRaw?.version || "",
      description: manifestRaw?.description?.trim() || "",
      entrypoint,
      schemaPath,
      previewFile,
      previewFiles,
      license: resolvedLicense || "Unknown",
      packages: [...packageSet].sort(),
      fields,
      shortcodes,
    },
  };
}
