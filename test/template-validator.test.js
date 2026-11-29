import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  validateManifestObject,
  validateSchemaObject,
  validateTemplateDirectory,
} from "../scripts/template-validator.mjs";

const TINY_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

test("validateManifestObject enforces canonical Litho manifest schema", () => {
  assert.deepEqual(
    validateManifestObject({
      $schema: "https://raw.githubusercontent.com/Litho-MD/litho-registry/main/schemas/manifest.schema.json",
      name: "Clean Report",
      version: "1.2.3-beta.1",
      description: "A clean report template.",
    }),
    [],
  );

  const bad = validateManifestObject({
    id: "io.github.example.clean-report",
    name: "A",
    version: "v1.0",
    description: "ok",
    extraKey: true,
    schema: "../escape.json",
  });
  assert.equal(bad.length, 5);
  assert.ok(bad.some((e) => e.includes('"id"')));
});

test("validateSchemaObject validates fields, shortcodes, and packages", () => {
  assert.deepEqual(
    validateSchemaObject({
      fields: {
        title: { type: "string", required: true },
        authors: { type: "array", item_template: "{{name}}", separator: ", " },
      },
      shortcodes: {
        callout: {
          kind: "block",
          params: { title: { type: "string", default: "Note" } },
          latex_template: "\\begin{tcolorbox}{{body}}\\end{tcolorbox}",
        },
      },
      packages: ["geometry", "tcolorbox"],
    }),
    [],
  );

  const bad = validateSchemaObject({
    fields: { bad: { type: "invalid-type" } },
    shortcodes: { empty: { kind: "inline" } },
    packages: ["dup", "dup"],
    unexpected: 1,
  });
  assert.equal(bad.length, 4);
});

test("validateTemplateDirectory validates complete template packages and rejects broken ones", async () => {
  const dir = await mkdtemp(join(tmpdir(), "litho-tpl-test-"));
  try {
    await mkdir(join(dir, "template"), { recursive: true });
    await writeFile(
      join(dir, "manifest.json"),
      JSON.stringify({
        name: "Demo Technical Notes",
        version: "1.0.0",
        description: "Demo notes template.",
      }),
    );
    await writeFile(
      join(dir, "schema.json"),
      JSON.stringify({
        fields: { title: { required: true }, show_toc: { default: false } },
        shortcodes: { summary: { latex_template: "\\textbf{{{body}}}" } },
      }),
    );
    await writeFile(
      join(dir, "template", "main.tex"),
      "\\documentclass{article}\n\\usepackage{geometry, hyperref}\n\\begin{document}\n{{body}}\n\\end{document}\n",
    );
    await writeFile(join(dir, "README.md"), "# Demo Technical Notes\n");
    await writeFile(join(dir, "LICENSE"), "MIT License\n");
    await writeFile(join(dir, "preview.png"), TINY_PNG);
    await writeFile(join(dir, "preview-2.png"), TINY_PNG);
    await writeFile(join(dir, "preview-3.png"), TINY_PNG);

    const ok = await validateTemplateDirectory(dir, { repoLicense: "MIT" });
    assert.equal(ok.valid, true, ok.errors.join("; "));
    assert.equal(ok.metadata.entrypoint, "template/main.tex");
    assert.equal(ok.metadata.schemaPath, "schema.json");
    assert.equal(ok.metadata.previewFile, "preview.png");
    assert.deepEqual(ok.metadata.previewFiles, ["preview.png", "preview-2.png", "preview-3.png"]);
    assert.equal(ok.metadata.license, "MIT");
    assert.deepEqual(ok.metadata.packages, ["geometry", "hyperref"]);
    assert.deepEqual(ok.metadata.fields, ["show_toc", "title"]);
    assert.deepEqual(ok.metadata.shortcodes, ["summary"]);

    // Corrupt preview images & remove {{body}}
    await writeFile(join(dir, "preview.png"), "not-a-png");
    await writeFile(join(dir, "preview-3.png"), "not-a-png");
    await writeFile(join(dir, "template", "main.tex"), "\\documentclass{article}\\begin{document}\\end{document}");
    const broken = await validateTemplateDirectory(dir, { repoLicense: "MIT" });
    assert.equal(broken.valid, false);
    assert.ok(broken.errors.some((e) => e.includes("{{body}}")));
    assert.ok(broken.errors.some((e) => e.includes("preview.png")));
    assert.ok(broken.errors.some((e) => e.includes("preview-3.png")));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
