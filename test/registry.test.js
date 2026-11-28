import assert from "node:assert/strict";
import test from "node:test";
import {
  delistTemplateEntry,
  readRegistry,
  upsertTemplateEntry,
  validateRegistryObject,
} from "../scripts/registry.mjs";
import { ALLOWED_CATEGORIES, ALLOWED_TAGS } from "../scripts/submission.mjs";

function makeEmptyRegistry() {
  return {
    $schema: "https://lithomd.tech/schemas/registry.schema.json",
    schemaVersion: 1,
    updatedAt: "2026-11-27T11:30:00.000Z",
    categories: [...ALLOWED_CATEGORIES],
    tags: [...ALLOWED_TAGS],
    retiredTemplateIds: [],
    templates: [],
  };
}

function makeEntry(id, repo, version = "1.0.0") {
  const commit = "1".repeat(40);
  const ts = "2026-11-27T12:00:00.000Z";
  return {
    id,
    name: `Template ${id}`,
    version,
    description: "A verified declarative LaTeX template.",
    category: "Academic & Thesis",
    tags: ["academic", "thesis"],
    repo,
    repoUrl: `https://github.com/${repo}`,
    owner: repo.split("/")[0],
    defaultBranch: "main",
    commit,
    entrypoint: "template/main.tex",
    schemaPath: "schema.json",
    previewUrl: `https://raw.githubusercontent.com/${repo}/${commit}/preview.png`,
    license: "MIT",
    stars: 5,
    archived: false,
    packages: ["geometry", "hyperref"],
    fields: ["title", "author"],
    shortcodes: ["abstract"],
    addedAt: ts,
    updatedAt: ts,
    submissionIssue: 1,
    verification: {
      status: "verified",
      commit,
      scannedAt: ts,
      baselineVersion: 1,
      outcome: "passed",
      evidenceSha256: "a".repeat(64),
      approvedBy: "abdxdev",
      approvedAt: ts,
    },
  };
}

test("repository registry.json is valid and matches taxonomy constants", async () => {
  const registry = await readRegistry();
  assert.deepEqual(validateRegistryObject(registry), []);
  assert.deepEqual(registry.categories, [...ALLOWED_CATEGORIES]);
  assert.deepEqual(registry.tags, [...ALLOWED_TAGS]);
});

test("upsertTemplateEntry sorts deterministically and preserves addedAt on update", () => {
  const base = makeEmptyRegistry();
  const entryB = makeEntry("io.github.litho-md.template-uet-thesis", "Litho-MD/template-uet-thesis", "1.0.0");
  const entryA = makeEntry("io.github.litho-md.template-kids-physics", "Litho-MD/template-kids-physics", "1.0.0");

  let next = upsertTemplateEntry(base, entryB, { now: "2026-11-27T12:00:00.000Z" });
  next = upsertTemplateEntry(next, entryA, { now: "2026-11-27T12:05:00.000Z" });
  assert.deepEqual(validateRegistryObject(next), []);
  assert.deepEqual(next.templates.map((t) => t.id), [entryA.id, entryB.id]);

  // Update entryB preserves original addedAt
  const entryB2 = makeEntry(entryB.id, entryB.repo, "1.1.0");
  next = upsertTemplateEntry(next, entryB2, { now: "2026-11-28T00:00:00.000Z" });
  assert.deepEqual(validateRegistryObject(next), []);
  const found = next.templates.find((t) => t.id === entryB.id);
  assert.equal(found.version, "1.1.0");
  assert.equal(found.addedAt, "2026-11-27T12:00:00.000Z");
  assert.equal(found.updatedAt, "2026-11-28T00:00:00.000Z");
});

test("delistTemplateEntry removes template and prevents re-listing retired IDs", () => {
  const base = makeEmptyRegistry();
  const entry = makeEntry("io.github.litho-md.template-uet-thesis", "Litho-MD/template-uet-thesis");
  const listed = upsertTemplateEntry(base, entry, { now: "2026-11-27T12:00:00.000Z" });

  const delisted = delistTemplateEntry(listed, entry.id, { retireId: true, now: "2026-11-28T00:00:00.000Z" });
  assert.deepEqual(validateRegistryObject(delisted), []);
  assert.equal(delisted.templates.length, 0);
  assert.deepEqual(delisted.retiredTemplateIds, [entry.id]);

  assert.throws(() => upsertTemplateEntry(delisted, entry), /retired/);
});
