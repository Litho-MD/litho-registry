import { appendFile } from "node:fs/promises";
import {
  downloadRepositorySnapshot,
  fetchCommitSha,
  fetchIssue,
  fetchIssueComments,
  fetchRepositoryMetadata,
  getCollaboratorPermission,
} from "./github.mjs";
import {
  readRegistry,
  upsertTemplateEntry,
  writeRegistry,
} from "./registry.mjs";
import {
  parseSecurityBaselineComment,
  runSecurityBaseline,
} from "./security-baseline.mjs";
import {
  parseSubmissionIssue,
  parseUpdateIssue,
} from "./submission.mjs";
import { validateTemplateDirectory } from "./template-validator.mjs";

const AUTHORIZED_PERMISSIONS = new Set(["admin", "maintain", "write"]);

class ApprovalError extends Error {
  constructor(reason, action) {
    super(reason);
    this.name = "ApprovalError";
    this.reason = reason;
    this.action = action;
  }
}

async function writeGithubOutput(entries) {
  const outputPath = process.env.GITHUB_OUTPUT;
  if (!outputPath) return;
  const lines = Object.entries(entries).map(([k, v]) => `${k}=${String(v ?? "").replace(/[\r\n]+/g, " ")}`);
  await appendFile(outputPath, `${lines.join("\n")}\n`, "utf8");
}

function findLatestBotSecurityBaseline(comments) {
  const candidates = [];
  for (const comment of comments) {
    const login = comment?.user?.login || "";
    if (login !== "github-actions[bot]") continue;
    const parsed = parseSecurityBaselineComment(comment.body);
    if (!parsed) continue;
    candidates.push({
      id: comment.id,
      createdAt: comment.created_at,
      updatedAt: comment.updated_at,
      record: parsed,
    });
  }
  candidates.sort((a, b) => {
    const t = String(a.createdAt || "").localeCompare(String(b.createdAt || ""));
    return t !== 0 ? t : (a.id || 0) - (b.id || 0);
  });
  return candidates.at(-1) || null;
}

async function main() {
  const token = process.env.GITHUB_TOKEN || "";
  const registryRepo = process.env.GITHUB_REPOSITORY || "";
  const approverLogin = process.env.APPROVER_LOGIN || "";
  const issueNumber = Number(process.env.ISSUE_NUMBER || "0");
  const expectedTitle = process.env.APPROVED_ISSUE_TITLE || "";
  const expectedBody = process.env.APPROVED_ISSUE_BODY || "";
  const isUpdate = process.env.IS_TEMPLATE_UPDATE === "true";

  if (!token || !registryRepo || !approverLogin || !Number.isInteger(issueNumber) || issueNumber < 1) {
    throw new ApprovalError(
      "Missing required GitHub Actions environment variables for approval.",
      "Review the workflow configuration before reapplying `approved-and-verified`.",
    );
  }

  // 1. Verify approver has write/maintain/admin permission on the registry repository.
  const permission = await getCollaboratorPermission(registryRepo, approverLogin, { token });
  if (!AUTHORIZED_PERMISSIONS.has(permission)) {
    throw new ApprovalError(
      `Actor \`${approverLogin}\` has \`${permission}\` permission and is not authorized to approve registry publications.`,
      "Only repository maintainers with write, maintain, or admin access may apply `approved-and-verified`.",
    );
  }

  // 2. Fetch live issue state and verify integrity (anti-TOCTOU).
  const liveIssue = await fetchIssue(registryRepo, issueNumber, { token });
  if (!liveIssue || liveIssue.pull_request) {
    throw new ApprovalError(
      `Issue #${issueNumber} is not an approvable issue.`,
      "Only open template submission or update issues can be approved.",
    );
  }
  if (liveIssue.state !== "open") {
    throw new ApprovalError(
      `Issue #${issueNumber} is no longer open.`,
      "Reopen the issue and re-validate before reapplying `approved-and-verified`.",
    );
  }

  const labelNames = new Set((liveIssue.labels || []).map((l) => l.name));
  if (labelNames.has("listed")) {
    throw new ApprovalError(
      `Issue #${issueNumber} is already marked \`listed\`.`,
      "No further action is required.",
    );
  }
  const requiredTypeLabel = isUpdate ? "template-update" : "submission";
  for (const required of [requiredTypeLabel, "validated", "approved-and-verified"]) {
    if (!labelNames.has(required)) {
      throw new ApprovalError(
        `Issue #${issueNumber} is missing required label \`${required}\`.`,
        "Wait for automated validation to pass and ensure all required labels are present before reapplying `approved-and-verified`.",
      );
    }
  }
  for (const blocking of ["needs-fixes", "security-needs-fixes"]) {
    if (labelNames.has(blocking)) {
      throw new ApprovalError(
        `Issue #${issueNumber} still has blocking label \`${blocking}\`.`,
        "Resolve all validation and security baseline issues and re-run validation before approving.",
      );
    }
  }

  if (liveIssue.title !== expectedTitle || (liveIssue.body || "") !== expectedBody) {
    throw new ApprovalError(
      "The issue title or body changed after approval was requested.",
      "Review the updated submission, wait for fresh validation, and reapply `approved-and-verified`.",
    );
  }

  // 3. Parse submission / update form.
  let submission;
  try {
    submission = isUpdate
      ? parseUpdateIssue({ title: liveIssue.title, body: liveIssue.body || "" })
      : parseSubmissionIssue({ title: liveIssue.title, body: liveIssue.body || "" });
  } catch (err) {
    throw new ApprovalError(
      `Submission form is invalid: ${err.message}`,
      "Fix the submission form and re-run validation before approving.",
    );
  }

  // 4. Locate latest bot-authored security baseline report and verify it matches this issue.
  const comments = await fetchIssueComments(registryRepo, issueNumber, { token });
  const latestBaseline = findLatestBotSecurityBaseline(comments);
  if (!latestBaseline) {
    throw new ApprovalError(
      "No bot-authored Automated Security Baseline report was found on this issue.",
      "Edit the issue to trigger validation and inspect the generated security baseline report before approving.",
    );
  }

  const reviewed = latestBaseline.record;
  if (reviewed.outcome === "needs-fixes") {
    throw new ApprovalError(
      "The latest Automated Security Baseline report has blocking findings (`needs-fixes`).",
      "Resolve the security findings in the template repository and re-validate before approving.",
    );
  }
  if (
    reviewed.templateId !== submission.repository.templateId
    || reviewed.repo.toLowerCase() !== submission.repository.fullName.toLowerCase()
  ) {
    throw new ApprovalError(
      `Security baseline report targets \`${reviewed.repo}\` (\`${reviewed.templateId}\`), which does not match this submission (\`${submission.repository.fullName}\`).`,
      "Edit the issue to trigger a fresh validation run on the current repository URL.",
    );
  }

  // 5. Verify registry eligibility and live GitHub repository state.
  const registry = await readRegistry();
  const existingEntry = registry.templates.find((t) => t.id === submission.repository.templateId) || null;

  if (!isUpdate) {
    if (registry.retiredTemplateIds.includes(submission.repository.templateId)) {
      throw new ApprovalError(
        `Template ID \`${submission.repository.templateId}\` is retired.`,
        "Retired template IDs cannot be republished.",
      );
    }
    if (existingEntry) {
      throw new ApprovalError(
        `Template \`${submission.repository.templateId}\` is already listed in \`registry.json\`.`,
        "Use the Update Template issue form to update a listed template.",
      );
    }
  } else if (!existingEntry) {
    throw new ApprovalError(
      `Template \`${submission.repository.templateId}\` is not currently listed in \`registry.json\`.`,
      "Use the Submit Template issue form to add a new template.",
    );
  }

  const repoMeta = await fetchRepositoryMetadata(submission.repository.fullName, { token });
  if (repoMeta.isPrivate || repoMeta.archived || repoMeta.disabled) {
    throw new ApprovalError(
      `Repository \`${repoMeta.fullName}\` is private, archived, or disabled.`,
      "Ensure the repository is public and active before approving.",
    );
  }
  if (repoMeta.templateId !== submission.repository.templateId) {
    throw new ApprovalError(
      `Repository canonical identity changed to \`${repoMeta.fullName}\` (\`${repoMeta.templateId}\`).`,
      "Update the Repository URL in the issue and re-validate.",
    );
  }

  const expectedRef = isUpdate && submission.targetCommit ? submission.targetCommit : repoMeta.defaultBranch;
  const currentUpstreamSha = await fetchCommitSha(repoMeta.fullName, expectedRef, { token });
  if (currentUpstreamSha !== reviewed.commit) {
    throw new ApprovalError(
      `Upstream commit changed since validation (reviewed \`${reviewed.commit}\`, current \`${currentUpstreamSha}\`).`,
      "Edit the issue to re-run validation on the current commit, review the fresh report, and reapply `approved-and-verified`.",
    );
  }

  // 6. Download the exact reviewed commit snapshot and re-run validation + security scan.
  const snapshot = await downloadRepositorySnapshot(repoMeta.fullName, reviewed.commit, { token });
  let templateResult;
  let freshBaseline;
  try {
    templateResult = await validateTemplateDirectory(snapshot.dir, {
      requireReadme: true,
      requireLicense: true,
      repoLicense: repoMeta.license,
    });
    if (!templateResult.valid) {
      throw new ApprovalError(
        `Template validation failed on recheck: ${templateResult.errors.join("; ")}`,
        "Fix the reported issues and re-validate before approving.",
      );
    }
    freshBaseline = await runSecurityBaseline(snapshot.dir, {
      schemaRaw: templateResult.schemaRaw,
      schemaPath: templateResult.metadata.schemaPath || "schema.json",
    });
  } finally {
    await snapshot.cleanup();
  }

  if (freshBaseline.outcome === "needs-fixes") {
    throw new ApprovalError(
      "Automated Security Baseline failed on exact-commit recheck.",
      "Resolve the blocking security findings and re-validate before approving.",
    );
  }
  if (freshBaseline.evidenceSha256 !== reviewed.evidenceSha256) {
    throw new ApprovalError(
      "Repository snapshot digest changed between validation and approval recheck.",
      "Edit the issue to re-run validation and inspect the new report before approving.",
    );
  }

  // 7. Upsert into registry.json.
  const now = new Date().toISOString();
  const meta = templateResult.metadata;
  const previewBase = `https://raw.githubusercontent.com/${repoMeta.fullName}/${reviewed.commit}/`;
  const previewImages = (meta.previewFiles ?? []).map((file) => `${previewBase}${file}`);

  const entry = {
    id: repoMeta.templateId,
    name: meta.name,
    version: meta.version,
    description: meta.description,
    category: isUpdate ? existingEntry.category : submission.category,
    tags: isUpdate ? existingEntry.tags : submission.tags,
    repo: repoMeta.fullName,
    repoUrl: repoMeta.repoUrl,
    owner: repoMeta.owner,
    defaultBranch: repoMeta.defaultBranch,
    commit: reviewed.commit,
    entrypoint: meta.entrypoint,
    schemaPath: meta.schemaPath,
    previewImages,
    license: meta.license,
    stars: repoMeta.stars,
    archived: repoMeta.archived,
    packages: meta.packages,
    fields: meta.fields,
    shortcodes: meta.shortcodes,
    addedAt: isUpdate ? existingEntry.addedAt : now,
    updatedAt: now,
    submissionIssue: issueNumber,
    verification: {
      status: "verified",
      commit: reviewed.commit,
      scannedAt: freshBaseline.scannedAt,
      baselineVersion: freshBaseline.baselineVersion,
      outcome: freshBaseline.outcome,
      evidenceSha256: freshBaseline.evidenceSha256,
      approvedBy: approverLogin,
      approvedAt: now,
    },
  };

  const updated = upsertTemplateEntry(registry, entry, { now });
  await writeRegistry(updated);

  await writeGithubOutput({
    publication_kind: isUpdate ? "update" : "listing",
    template_id: entry.id,
    template_name: entry.name,
    template_version: entry.version,
    submission_repo: entry.repo,
    approved_commit: entry.commit,
    preview_count: (meta.previewFiles ?? []).length,
    baseline_comment_id: latestBaseline.id,
  });

  console.log(`Prepared ${isUpdate ? "update" : "listing"} for ${entry.id}@${entry.version} (${entry.commit}).`);
}

main().catch(async (err) => {
  if (err instanceof ApprovalError) {
    console.error(`Approval rejected: ${err.reason}`);
    await writeGithubOutput({
      failure_reason: err.reason,
      failure_action: err.action,
    });
    process.exit(1);
  }
  console.error(err);
  await writeGithubOutput({
    failure_reason: `Unexpected approval error: ${err.message}`,
    failure_action: "Check the workflow logs before reapplying `approved-and-verified`.",
  });
  process.exit(1);
});
