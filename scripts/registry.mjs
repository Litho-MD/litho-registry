import { readFile, rename, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const TEMPLATE_ID_RE = /^io\.github\.[a-z0-9_.-]+\.[a-z0-9_.-]+$/;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const REPO_URL_RE = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const SHA40_RE = /^[0-9a-f]{40}$/;
const SHA64_RE = /^[0-9a-f]{64}$/;
const TAG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const DEFAULT_REGISTRY_PATH = resolve(import.meta.dirname, "..", "registry.json");

function isIsoDateString(value) {
  return typeof value === "string" && !Number.isNaN(Date.parse(value)) && value.endsWith("Z");
}

export async function readRegistry(registryPath = DEFAULT_REGISTRY_PATH) {
  const raw = await readFile(registryPath, "utf8");
  return JSON.parse(raw);
}

export async function writeRegistry(registry, registryPath = DEFAULT_REGISTRY_PATH) {
  const normalized = normalizeRegistry(registry);
  const errors = validateRegistryObject(normalized);
  if (errors.length > 0) {
    throw new Error(`Refusing to write invalid registry.json:\n- ${errors.join("\n- ")}`);
  }
  const tmpPath = `${registryPath}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(tmpPath, `${JSON.stringify(normalized, null, 2)}\n`, "utf8");
  await rename(tmpPath, registryPath);
  return normalized;
}

export function normalizeRegistry(registry) {
  return {
    ...(registry.$schema ? { $schema: registry.$schema } : {}),
    schemaVersion: registry.schemaVersion,
    updatedAt: registry.updatedAt,
    categories: [...registry.categories],
    tags: [...new Set(registry.tags)].sort(),
    retiredTemplateIds: [...new Set(registry.retiredTemplateIds)].sort(),
    templates: [...registry.templates]
      .map((tpl) => ({
        ...tpl,
        tags: [...new Set(tpl.tags)].sort(),
        packages: [...new Set(tpl.packages)].sort(),
        fields: [...new Set(tpl.fields)].sort(),
        shortcodes: [...new Set(tpl.shortcodes)].sort(),
        previewImages: Array.isArray(tpl.previewImages)
          ? [...new Set(tpl.previewImages)]
          : [],
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  };
}

export function validateRegistryObject(registry) {
  const errors = [];
  if (!registry || typeof registry !== "object" || Array.isArray(registry)) {
    return ["registry.json must be a JSON object."];
  }

  const allowedTopKeys = new Set([
    "$schema",
    "schemaVersion",
    "updatedAt",
    "categories",
    "tags",
    "retiredTemplateIds",
    "templates",
  ]);
  for (const key of Object.keys(registry)) {
    if (!allowedTopKeys.has(key)) {
      errors.push(`registry.json contains unexpected top-level property "${key}".`);
    }
  }

  if (registry.schemaVersion !== 1) {
    errors.push("registry.json schemaVersion must be 1.");
  }
  if (!isIsoDateString(registry.updatedAt)) {
    errors.push("registry.json updatedAt must be a valid UTC ISO-8601 timestamp.");
  }
  if (!Array.isArray(registry.categories) || registry.categories.length === 0) {
    errors.push("registry.json categories must be a non-empty array.");
  }
  if (!Array.isArray(registry.tags) || registry.tags.length === 0) {
    errors.push("registry.json tags must be a non-empty array.");
  }
  if (!Array.isArray(registry.retiredTemplateIds)) {
    errors.push("registry.json retiredTemplateIds must be an array.");
  }
  if (!Array.isArray(registry.templates)) {
    errors.push("registry.json templates must be an array.");
  }

  if (errors.length > 0) return errors;

  const categorySet = new Set(registry.categories);
  const tagSet = new Set(registry.tags);
  for (const t of registry.tags) {
    if (typeof t !== "string" || !TAG_RE.test(t)) {
      errors.push(`registry.json taxonomy tag "${t}" must be lowercase kebab-case.`);
    }
  }

  const retiredSet = new Set();
  for (const id of registry.retiredTemplateIds) {
    if (typeof id !== "string" || !TEMPLATE_ID_RE.test(id)) {
      errors.push(`registry.json retiredTemplateIds contains invalid ID "${id}".`);
    } else if (retiredSet.has(id)) {
      errors.push(`registry.json retiredTemplateIds contains duplicate ID "${id}".`);
    } else {
      retiredSet.add(id);
    }
  }

  const seenIds = new Set();
  const seenRepos = new Set();
  let prevId = "";

  const allowedEntryKeys = new Set([
    "id",
    "name",
    "version",
    "description",
    "category",
    "tags",
    "repo",
    "repoUrl",
    "owner",
    "defaultBranch",
    "commit",
    "entrypoint",
    "schemaPath",
    "previewImages",
    "license",
    "stars",
    "archived",
    "packages",
    "fields",
    "shortcodes",
    "addedAt",
    "updatedAt",
    "submissionIssue",
    "verification",
  ]);

  const allowedVerificationKeys = new Set([
    "status",
    "commit",
    "scannedAt",
    "baselineVersion",
    "outcome",
    "evidenceSha256",
    "approvedBy",
    "approvedAt",
  ]);

  for (let i = 0; i < registry.templates.length; i += 1) {
    const tpl = registry.templates[i];
    const prefix = `templates[${i}] (${tpl?.id || "unknown"})`;

    if (!tpl || typeof tpl !== "object" || Array.isArray(tpl)) {
      errors.push(`${prefix} must be an object.`);
      continue;
    }

    for (const key of Object.keys(tpl)) {
      if (!allowedEntryKeys.has(key)) {
        errors.push(`${prefix} has unsupported property "${key}".`);
      }
    }

    if (typeof tpl.id !== "string" || !TEMPLATE_ID_RE.test(tpl.id)) {
      errors.push(`${prefix} has invalid template ID.`);
    } else {
      if (seenIds.has(tpl.id)) errors.push(`${prefix} duplicates template ID "${tpl.id}".`);
      if (retiredSet.has(tpl.id)) errors.push(`${prefix} uses a retired template ID "${tpl.id}".`);
      if (prevId && prevId.localeCompare(tpl.id) > 0) {
        errors.push(`${prefix} is out of sorted order (expected sorted by id).`);
      }
      seenIds.add(tpl.id);
      prevId = tpl.id;
    }

    if (typeof tpl.name !== "string" || tpl.name.length < 2 || tpl.name.length > 160) {
      errors.push(`${prefix} name must be 2..160 characters.`);
    }
    if (typeof tpl.version !== "string" || !SEMVER_RE.test(tpl.version)) {
      errors.push(`${prefix} version "${tpl.version}" must be valid semver.`);
    }
    if (typeof tpl.description !== "string" || tpl.description.length > 1000) {
      errors.push(`${prefix} description must be a string <= 1000 chars.`);
    }
    if (!categorySet.has(tpl.category)) {
      errors.push(`${prefix} category "${tpl.category}" is not in registry categories.`);
    }
    if (!Array.isArray(tpl.tags) || tpl.tags.length < 1 || tpl.tags.length > 4) {
      errors.push(`${prefix} tags must contain 1..4 items.`);
    } else {
      for (const tag of tpl.tags) {
        if (!tagSet.has(tag)) {
          errors.push(`${prefix} tag "${tag}" is not in registry tags.`);
        }
      }
    }

    if (typeof tpl.repo !== "string" || !REPO_RE.test(tpl.repo)) {
      errors.push(`${prefix} repo must be "owner/repo".`);
    } else {
      const repoKey = tpl.repo.toLowerCase();
      if (seenRepos.has(repoKey)) errors.push(`${prefix} duplicates repository "${tpl.repo}".`);
      seenRepos.add(repoKey);
    }

    if (typeof tpl.repoUrl !== "string" || !REPO_URL_RE.test(tpl.repoUrl) || tpl.repoUrl !== `https://github.com/${tpl.repo}`) {
      errors.push(`${prefix} repoUrl must match https://github.com/${tpl.repo}.`);
    }
    if (typeof tpl.owner !== "string" || !tpl.owner) {
      errors.push(`${prefix} owner is required.`);
    }
    if (typeof tpl.defaultBranch !== "string" || !tpl.defaultBranch) {
      errors.push(`${prefix} defaultBranch is required.`);
    }
    if (typeof tpl.commit !== "string" || !SHA40_RE.test(tpl.commit)) {
      errors.push(`${prefix} commit must be a 40-char lowercase hex SHA.`);
    }
    if (tpl.entrypoint !== "template/main.tex" && tpl.entrypoint !== "main.tex") {
      errors.push(`${prefix} entrypoint must be "template/main.tex" or "main.tex".`);
    }
    if (tpl.schemaPath !== null && typeof tpl.schemaPath !== "string") {
      errors.push(`${prefix} schemaPath must be a string or null.`);
    }
    if (!Array.isArray(tpl.previewImages) || tpl.previewImages.length > 6) {
      errors.push(`${prefix} previewImages must be an array of at most 6 ordered preview URLs.`);
    } else {
      const seenPreviews = new Set(tpl.previewImages);
      if (seenPreviews.size !== tpl.previewImages.length) {
        errors.push(`${prefix} previewImages contains duplicate URLs.`);
      }
      for (const url of tpl.previewImages) {
        if (typeof url !== "string" || !url.startsWith("https://")) {
          errors.push(`${prefix} previewImages entries must be https:// URLs.`);
        }
      }
    }
    if (typeof tpl.license !== "string" || !tpl.license) {
      errors.push(`${prefix} license is required.`);
    }
    if (!Number.isInteger(tpl.stars) || tpl.stars < 0) {
      errors.push(`${prefix} stars must be a non-negative integer.`);
    }
    if (typeof tpl.archived !== "boolean") {
      errors.push(`${prefix} archived must be a boolean.`);
    }
    for (const arrField of ["packages", "fields", "shortcodes"]) {
      if (!Array.isArray(tpl[arrField]) || tpl[arrField].some((x) => typeof x !== "string" || !x)) {
        errors.push(`${prefix} ${arrField} must be an array of non-empty strings.`);
      }
    }
    if (!isIsoDateString(tpl.addedAt)) errors.push(`${prefix} addedAt must be a UTC ISO timestamp.`);
    if (!isIsoDateString(tpl.updatedAt)) errors.push(`${prefix} updatedAt must be a UTC ISO timestamp.`);
    if (!Number.isInteger(tpl.submissionIssue) || tpl.submissionIssue < 1) {
      errors.push(`${prefix} submissionIssue must be a positive integer.`);
    }

    const v = tpl.verification;
    if (!v || typeof v !== "object" || Array.isArray(v)) {
      errors.push(`${prefix} verification must be an object.`);
    } else {
      for (const k of Object.keys(v)) {
        if (!allowedVerificationKeys.has(k)) {
          errors.push(`${prefix} verification has unsupported property "${k}".`);
        }
      }
      if (v.status !== "verified") errors.push(`${prefix} verification.status must be "verified".`);
      if (v.commit !== tpl.commit) errors.push(`${prefix} verification.commit must match template commit.`);
      if (!isIsoDateString(v.scannedAt)) errors.push(`${prefix} verification.scannedAt must be a UTC ISO timestamp.`);
      if (!Number.isInteger(v.baselineVersion) || v.baselineVersion < 1) {
        errors.push(`${prefix} verification.baselineVersion must be a positive integer.`);
      }
      if (v.outcome !== "passed" && v.outcome !== "review-required") {
        errors.push(`${prefix} verification.outcome must be "passed" or "review-required".`);
      }
      if (typeof v.evidenceSha256 !== "string" || !SHA64_RE.test(v.evidenceSha256)) {
        errors.push(`${prefix} verification.evidenceSha256 must be a 64-char hex SHA-256.`);
      }
      if (typeof v.approvedBy !== "string" || !v.approvedBy) {
        errors.push(`${prefix} verification.approvedBy is required.`);
      }
      if (!isIsoDateString(v.approvedAt)) errors.push(`${prefix} verification.approvedAt must be a UTC ISO timestamp.`);
    }
  }

  return errors;
}

export function upsertTemplateEntry(registry, entry, { now = new Date().toISOString() } = {}) {
  if (registry.retiredTemplateIds.includes(entry.id)) {
    throw new Error(`Template ID "${entry.id}" is retired and cannot be listed.`);
  }
  const existingIdx = registry.templates.findIndex((t) => t.id === entry.id);
  const templates = [...registry.templates];
  if (existingIdx >= 0) {
    templates[existingIdx] = {
      ...entry,
      addedAt: templates[existingIdx].addedAt,
      updatedAt: now,
    };
  } else {
    templates.push({
      ...entry,
      addedAt: entry.addedAt || now,
      updatedAt: now,
    });
  }
  return normalizeRegistry({
    ...registry,
    updatedAt: now,
    templates,
  });
}

export function delistTemplateEntry(registry, templateId, { retireId = true, now = new Date().toISOString() } = {}) {
  const id = String(templateId || "").trim().toLowerCase();
  const exists = registry.templates.some((t) => t.id === id);
  if (!exists) {
    throw new Error(`Template "${id}" is not currently listed in registry.json.`);
  }
  const templates = registry.templates.filter((t) => t.id !== id);
  const retiredTemplateIds = retireId
    ? [...new Set([...registry.retiredTemplateIds, id])]
    : [...registry.retiredTemplateIds];

  return normalizeRegistry({
    ...registry,
    updatedAt: now,
    retiredTemplateIds,
    templates,
  });
}

if (import.meta.url === pathToFileURL(process.argv[1]).href && process.argv.includes("--check")) {
  const registry = await readRegistry();
  const errors = validateRegistryObject(registry);
  if (errors.length > 0) {
    console.error("registry.json validation failed:");
    for (const err of errors) console.error(`  - ${err}`);
    process.exit(1);
  }
  console.log(`registry.json OK (${registry.templates.length} template(s), ${registry.retiredTemplateIds.length} retired ID(s)).`);
}
