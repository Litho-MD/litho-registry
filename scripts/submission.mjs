import { isValidCommitSha, parseGitHubRepository } from "./github.mjs";

export const SUBMISSION_TITLE_PREFIX = "[Template]:";
export const UPDATE_TITLE_PREFIX = "[Update]:";

export const ALLOWED_CATEGORIES = Object.freeze([
  "Academic & Thesis",
  "Assignment & Lab",
  "Book & Guide",
  "Notes & Study",
  "Paper & Journal",
  "Presentation",
  "Report & Proposal",
  "Resume & CV",
  "Other",
]);

export const ALLOWED_TAGS = Object.freeze([
  "academic",
  "assignment",
  "book",
  "cheat-sheet",
  "corporate",
  "cv",
  "documentation",
  "education",
  "lab-report",
  "notes",
  "paper",
  "proposal",
  "report",
  "science",
  "slides",
  "thesis",
]);

export const MAX_SUBMISSION_TAGS = 4;

export const SUBMISSION_CHECKLIST = Object.freeze([
  "The repository is public and contains manifest.json, a LaTeX entrypoint with {{body}}, README.md, and a license.",
  "I have validated the template locally and confirmed it only uses declarative LaTeX and vetted packages.",
  "I confirm that I own or have permission to submit this template and its bundled assets and preview image.",
  "I understand that approval is for registry listing and verifies the exact reviewed commit.",
]);

export const UPDATE_CHECKLIST = Object.freeze([
  "I have updated the semantic version in manifest.json (if releasing a new version) and validated the template locally.",
  "I confirm that I own or have permission to publish this update and its bundled assets.",
  "I understand that approval verifies and pins the exact reviewed commit in registry.json.",
]);

const SUBMISSION_HEADINGS = new Set([
  "Repository URL",
  "Category",
  "Tags",
  "Suggest a missing tag",
  "Maintainer notes",
  "Submission checklist",
]);

const UPDATE_HEADINGS = new Set([
  "Template ID",
  "Repository URL",
  "Target commit SHA (optional)",
  "Release notes",
  "Update checklist",
]);

export class SubmissionFormatError extends Error {
  constructor(code, message, context = {}) {
    super(message);
    this.name = "SubmissionFormatError";
    this.code = code;
    this.context = Object.freeze({ ...context });
  }
}

function parseFormSections(body, headingSet) {
  const text = String(body || "");
  const markers = [...text.matchAll(/^###\s+(.+?)\s*$/gm)]
    .filter((m) => headingSet.has(m[1]))
    .map((m) => ({
      heading: m[1],
      start: m.index,
      contentStart: m.index + m[0].length,
    }));

  const sections = new Map();
  for (let i = 0; i < markers.length; i += 1) {
    const marker = markers[i];
    if (sections.has(marker.heading)) {
      throw new SubmissionFormatError(
        "submission-field-repeated",
        `Issue form repeats the "${marker.heading}" field.`,
        { heading: marker.heading },
      );
    }
    const end = markers[i + 1]?.start ?? text.length;
    sections.set(marker.heading, text.slice(marker.contentStart, end).trim());
  }
  return sections;
}

function normalizeOptional(value) {
  const trimmed = String(value || "").trim();
  if (!trimmed || trimmed === "_No response_") {
    return "";
  }
  return trimmed;
}

function requireSection(sections, heading) {
  const value = sections.get(heading);
  if (value === undefined) {
    throw new SubmissionFormatError(
      "submission-field-missing",
      `Submission is missing the "${heading}" field.`,
      { heading },
    );
  }
  return value;
}

function normalizeTag(raw) {
  return raw
    .trim()
    .replace(/^[-*]\s*/, "")
    .toLowerCase()
    .replace(/[\s_]+/g, "-");
}

function parseTags(rawTags) {
  const cleaned = normalizeOptional(rawTags);
  if (!cleaned) {
    throw new SubmissionFormatError("tags-missing", `Select between 1 and ${MAX_SUBMISSION_TAGS} tags.`);
  }

  const rawParts = cleaned
    .split(/[\r\n,]+/)
    .map(normalizeTag)
    .filter(Boolean);

  const unique = [...new Set(rawParts)];
  if (unique.length === 0) {
    throw new SubmissionFormatError("tags-missing", `Select between 1 and ${MAX_SUBMISSION_TAGS} tags.`);
  }
  if (unique.length > MAX_SUBMISSION_TAGS) {
    throw new SubmissionFormatError(
      "too-many-tags",
      `Selected ${unique.length} tags; submissions may include at most ${MAX_SUBMISSION_TAGS} tags.`,
      { count: unique.length, max: MAX_SUBMISSION_TAGS },
    );
  }

  const allowedSet = new Set(ALLOWED_TAGS);
  const invalid = unique.filter((tag) => !allowedSet.has(tag));
  if (invalid.length > 0) {
    throw new SubmissionFormatError(
      "invalid-tags",
      `Unsupported tag(s): ${invalid.join(", ")}. Allowed tags: ${ALLOWED_TAGS.join(", ")}.`,
      { invalid },
    );
  }

  return unique.sort();
}

function verifyChecklist(rawChecklist, expectedItems) {
  const checked = new Set();
  for (const line of String(rawChecklist || "").split(/\r?\n/)) {
    const match = line.match(/^\s*-\s*\[([xX])\]\s+(.+?)\s*$/);
    if (match) {
      checked.add(match[2].trim());
    }
  }

  const missing = expectedItems.filter((item) => !checked.has(item));
  if (missing.length > 0) {
    throw new SubmissionFormatError(
      "checklist-incomplete",
      `Every checklist item must be confirmed:\n${missing.map((m) => `- ${m}`).join("\n")}`,
      { missing },
    );
  }
}

export function parseSubmissionIssue({ title, body }) {
  const sections = parseFormSections(body, SUBMISSION_HEADINGS);

  const repoRaw = normalizeOptional(requireSection(sections, "Repository URL"));
  let repository;
  try {
    repository = parseGitHubRepository(repoRaw);
  } catch (err) {
    throw new SubmissionFormatError("invalid-repository-url", err.message);
  }

  const category = normalizeOptional(requireSection(sections, "Category"));
  if (!ALLOWED_CATEGORIES.includes(category)) {
    throw new SubmissionFormatError(
      "invalid-category",
      `Invalid category "${category}". Allowed categories: ${ALLOWED_CATEGORIES.join(", ")}.`,
      { category },
    );
  }

  const tags = parseTags(requireSection(sections, "Tags"));
  const suggestedTag = normalizeOptional(sections.get("Suggest a missing tag") || "");
  const notes = normalizeOptional(sections.get("Maintainer notes") || "");

  verifyChecklist(requireSection(sections, "Submission checklist"), SUBMISSION_CHECKLIST);

  return {
    kind: "submission",
    title: String(title || "").trim(),
    repository,
    category,
    tags,
    suggestedTag,
    notes,
  };
}

export function parseUpdateIssue({ title, body }) {
  const sections = parseFormSections(body, UPDATE_HEADINGS);

  const templateId = normalizeOptional(requireSection(sections, "Template ID")).toLowerCase();
  if (!/^io\.github\.[a-z0-9_.-]+\.[a-z0-9_.-]+$/.test(templateId)) {
    throw new SubmissionFormatError(
      "invalid-template-id",
      `Invalid Template ID "${templateId}". Expected format: io.github.<owner>.<repo>.`,
      { templateId },
    );
  }

  const repoRaw = normalizeOptional(requireSection(sections, "Repository URL"));
  let repository;
  try {
    repository = parseGitHubRepository(repoRaw);
  } catch (err) {
    throw new SubmissionFormatError("invalid-repository-url", err.message);
  }

  if (repository.templateId !== templateId) {
    throw new SubmissionFormatError(
      "template-id-mismatch",
      `Template ID "${templateId}" does not match Repository URL "${repository.repoUrl}" (expected "${repository.templateId}").`,
      { templateId, expected: repository.templateId },
    );
  }

  const targetCommit = normalizeOptional(sections.get("Target commit SHA (optional)") || "").toLowerCase();
  if (targetCommit && !isValidCommitSha(targetCommit)) {
    throw new SubmissionFormatError(
      "invalid-commit-sha",
      `Target commit SHA "${targetCommit}" must be a full 40-character hexadecimal Git commit SHA.`,
      { targetCommit },
    );
  }

  const notes = normalizeOptional(sections.get("Release notes") || "");
  verifyChecklist(requireSection(sections, "Update checklist"), UPDATE_CHECKLIST);

  return {
    kind: "update",
    title: String(title || "").trim(),
    templateId,
    repository,
    targetCommit: targetCommit || null,
    notes,
  };
}
