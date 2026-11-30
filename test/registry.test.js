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
    $schema: "https://raw.githubusercontent.com/litho-md/litho-registry/main/schemas/registry.schema.json",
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
    previewImages: [`https://raw.githubusercontent.com/${repo}/${commit}/preview.png`],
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
  const entryB = makeEntry("io.github.litho-md.template-uet-thesis", "litho-md/template-uet-thesis", "1.0.0");
  const entryA = makeEntry("io.github.litho-md.template-kids-physics", "litho-md/template-kids-physics", "1.0.0");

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

test("previewImages requires an ordered list of https frames", () => {
  const base = makeEmptyRegistry();
  const entry = makeEntry("io.github.litho-md.template-notes", "litho-md/template-notes");
  const commit = entry.commit;
  const frames = [
    `https://raw.githubusercontent.com/litho-md/template-notes/${commit}/preview.png`,
    `https://raw.githubusercontent.com/litho-md/template-notes/${commit}/preview-2.png`,
    `https://raw.githubusercontent.com/litho-md/template-notes/${commit}/preview-3.png`,
  ];

  const withFrames = upsertTemplateEntry(base, { ...entry, previewImages: frames });
  assert.deepEqual(validateRegistryObject(withFrames), []);
  assert.deepEqual(withFrames.templates[0].previewImages, frames);

  const duplicate = {
    ...base,
    templates: [{ ...entry, previewImages: [frames[0], frames[0]] }],
  };
  assert.ok(validateRegistryObject(duplicate).some((e) => e.includes("duplicate")));

  const insecure = upsertTemplateEntry(base, {
    ...entry,
    previewImages: ["http://example.com/preview-2.png"],
  });
  assert.ok(validateRegistryObject(insecure).some((e) => e.includes("https://")));

  const tooMany = upsertTemplateEntry(base, {
    ...entry,
    previewImages: Array.from(
      { length: 7 },
      (_, i) => `https://raw.githubusercontent.com/litho-md/template-notes/${commit}/preview-${i + 1}.png`,
    ),
  });
  assert.ok(validateRegistryObject(tooMany).some((e) => e.includes("at most 6")));
});

test("delistTemplateEntry removes template and prevents re-listing retired IDs", () => {
  const base = makeEmptyRegistry();
  const entry = makeEntry("io.github.litho-md.template-uet-thesis", "litho-md/template-uet-thesis");
  const listed = upsertTemplateEntry(base, entry, { now: "2026-11-27T12:00:00.000Z" });

  const delisted = delistTemplateEntry(listed, entry.id, { retireId: true, now: "2026-11-28T00:00:00.000Z" });
  assert.deepEqual(validateRegistryObject(delisted), []);
  assert.equal(delisted.templates.length, 0);
  assert.deepEqual(delisted.retiredTemplateIds, [entry.id]);

  assert.throws(() => upsertTemplateEntry(delisted, entry), /retired/);
});
