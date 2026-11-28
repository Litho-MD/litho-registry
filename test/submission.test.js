import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import { parseGitHubRepository } from "../scripts/github.mjs";
import {
  ALLOWED_CATEGORIES,
  ALLOWED_TAGS,
  parseSubmissionIssue,
  parseUpdateIssue,
  SUBMISSION_CHECKLIST,
  UPDATE_CHECKLIST,
} from "../scripts/submission.mjs";

const ROOT = resolve(import.meta.dirname, "..");

function buildSubmissionBody({
  repo = "https://github.com/Litho-MD/template-uet-thesis",
  category = "Academic & Thesis",
  tags = "academic, thesis, report",
  suggestedTag = "_No response_",
  notes = "_No response_",
  checklist = SUBMISSION_CHECKLIST,
} = {}) {
  return [
    "### Repository URL",
    "",
    repo,
    "",
    "### Category",
    "",
    category,
    "",
    "### Tags",
    "",
    tags,
    "",
    "### Suggest a missing tag",
    "",
    suggestedTag,
    "",
    "### Maintainer notes",
    "",
    notes,
    "",
    "### Submission checklist",
    "",
    ...checklist.map((item) => `- [x] ${item}`),
  ].join("\n");
}

function buildUpdateBody({
  templateId = "io.github.litho-md.template-uet-thesis",
  repo = "https://github.com/Litho-MD/template-uet-thesis",
  commit = "_No response_",
  notes = "Updated title page margins.",
  checklist = UPDATE_CHECKLIST,
} = {}) {
  return [
    "### Template ID",
    "",
    templateId,
    "",
    "### Repository URL",
    "",
    repo,
    "",
    "### Target commit SHA (optional)",
    "",
    commit,
    "",
    "### Release notes",
    "",
    notes,
    "",
    "### Update checklist",
    "",
    ...checklist.map((item) => `- [x] ${item}`),
  ].join("\n");
}

test("parseGitHubRepository normalizes valid GitHub URLs and rejects invalid ones", () => {
  const parsed = parseGitHubRepository("https://github.com/Litho-MD/template-uet-thesis.git");
  assert.equal(parsed.owner, "Litho-MD");
  assert.equal(parsed.repo, "template-uet-thesis");
  assert.equal(parsed.fullName, "Litho-MD/template-uet-thesis");
  assert.equal(parsed.repoUrl, "https://github.com/Litho-MD/template-uet-thesis");
  assert.equal(parsed.templateId, "io.github.litho-md.template-uet-thesis");

  assert.throws(() => parseGitHubRepository("http://github.com/a/b"), /https:\/\//);
  assert.throws(() => parseGitHubRepository("https://gitlab.com/a/b"), /github\.com/);
  assert.throws(() => parseGitHubRepository("https://github.com/a/b/tree/main"), /exact form/);
  assert.throws(() => parseGitHubRepository("https://github.com/a/b?foo=bar"), /query strings/);
});

test("parseSubmissionIssue parses a valid submission issue", () => {
  const parsed = parseSubmissionIssue({
    title: "[Template]: UET Thesis",
    body: buildSubmissionBody(),
  });
  assert.equal(parsed.kind, "submission");
  assert.equal(parsed.repository.templateId, "io.github.litho-md.template-uet-thesis");
  assert.equal(parsed.category, "Academic & Thesis");
  assert.deepEqual(parsed.tags, ["academic", "report", "thesis"]);
  assert.equal(parsed.suggestedTag, "");
  assert.equal(parsed.notes, "");
});

test("parseSubmissionIssue enforces tag limits, taxonomy, and checklist", () => {
  const fourTags = parseSubmissionIssue({
    title: "[Template]: Four Tags",
    body: buildSubmissionBody({ tags: "academic, thesis, report, science" }),
  });
  assert.deepEqual(fourTags.tags, ["academic", "report", "science", "thesis"]);

  assert.throws(
    () => parseSubmissionIssue({ title: "[Template]: Test", body: buildSubmissionBody({ tags: "academic, thesis, report, science, education" }) }),
    /at most 4 tags/,
  );
  assert.throws(
    () => parseSubmissionIssue({ title: "[Template]: Test", body: buildSubmissionBody({ tags: "unknown-tag" }) }),
    /Unsupported tag/,
  );
  assert.throws(
    () => parseSubmissionIssue({ title: "[Template]: Test", body: buildSubmissionBody({ category: "Bogus" }) }),
    /Invalid category/,
  );
  assert.throws(
    () => parseSubmissionIssue({ title: "[Template]: Test", body: buildSubmissionBody({ checklist: SUBMISSION_CHECKLIST.slice(0, 2) }) }),
    /Every checklist item must be confirmed/,
  );
});

test("parseUpdateIssue validates matching template ID and optional commit SHA", () => {
  const sha = "a".repeat(40);
  const parsed = parseUpdateIssue({
    title: "[Update]: UET Thesis 1.1.0",
    body: buildUpdateBody({ commit: sha }),
  });
  assert.equal(parsed.kind, "update");
  assert.equal(parsed.templateId, "io.github.litho-md.template-uet-thesis");
  assert.equal(parsed.targetCommit, sha);

  assert.throws(
    () => parseUpdateIssue({ title: "[Update]: Bad", body: buildUpdateBody({ templateId: "io.github.other.repo" }) }),
    /does not match Repository URL/,
  );
  assert.throws(
    () => parseUpdateIssue({ title: "[Update]: Bad", body: buildUpdateBody({ commit: "not-a-sha" }) }),
    /40-character hexadecimal/,
  );
});

test("issue templates stay synchronized with submission.mjs taxonomy and checklists", async () => {
  const submitYml = await readFile(resolve(ROOT, ".github/ISSUE_TEMPLATE/submit-template.yml"), "utf8");
  const updateYml = await readFile(resolve(ROOT, ".github/ISSUE_TEMPLATE/update-template.yml"), "utf8");

  for (const cat of ALLOWED_CATEGORIES) {
    assert.ok(submitYml.includes(`- ${cat}`), `submit-template.yml missing category: ${cat}`);
  }
  for (const tag of ALLOWED_TAGS) {
    assert.ok(submitYml.includes(`- ${tag}`), `submit-template.yml missing tag: ${tag}`);
  }
  for (const item of SUBMISSION_CHECKLIST) {
    assert.ok(submitYml.includes(`- label: ${item}`), `submit-template.yml missing checklist item: ${item}`);
  }
  for (const item of UPDATE_CHECKLIST) {
    assert.ok(updateYml.includes(`- label: ${item}`), `update-template.yml missing checklist item: ${item}`);
  }
});
