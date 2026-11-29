import { appendFile, writeFile } from "node:fs/promises";
import {
  downloadRepositorySnapshot,
  fetchCommitSha,
  fetchRepositoryMetadata,
  GitHubError,
} from "./github.mjs";
import { readRegistry } from "./registry.mjs";
import {
  formatSecurityBaselineReport,
  runSecurityBaseline,
} from "./security-baseline.mjs";
import {
  parseSubmissionIssue,
  parseUpdateIssue,
  SubmissionFormatError,
} from "./submission.mjs";
import { validateTemplateDirectory } from "./template-validator.mjs";

const VALIDATION_MARKER = "<!-- litho-registry-validation -->";

async function writeGithubOutput(entries) {
  const outputPath = process.env.GITHUB_OUTPUT;
  if (!outputPath) return;
  const lines = Object.entries(entries).map(([k, v]) => `${k}=${String(v ?? "").replace(/[\r\n]+/g, " ")}`);
  await appendFile(outputPath, `${lines.join("\n")}\n`, "utf8");
}

function renderValidationFailure({ kind, errors, repo = null, templateId = null, commit = null }) {
  const heading = kind === "update"
    ? "## Template Update Validation — Needs Fixes"
    : "## Template Submission Validation — Needs Fixes";

  const lines = [VALIDATION_MARKER, heading, ""];
  if (templateId) lines.push(`- **Template ID:** \`${templateId}\``);
  if (repo) lines.push(`- **Repository:** \`${repo}\``);
  if (commit) lines.push(`- **Checked commit:** \`${commit}\``);
  if (templateId || repo || commit) lines.push("");

  lines.push("### Issues to fix", "");
  for (const err of errors) {
    lines.push(`- ${err}`);
  }
  lines.push(
    "",
    "Fix the issues above (push new commits to your repository and/or update this issue body), then edit this issue to re-run validation.",
  );
  return `${lines.join("\n")}\n`;
}

function renderValidationSuccess({
  kind,
  submission,
  repoMeta,
  commit,
  templateResult,
  baselineResult,
}) {
  const heading = kind === "update"
    ? "## Template Update Validation — Passed"
    : "## Template Submission Validation — Passed";

  const meta = templateResult.metadata;
  const lines = [
    VALIDATION_MARKER,
    heading,
    "",
    `- **Template ID:** \`${repoMeta.templateId}\``,
    `- **Name:** ${meta.name}`,
    `- **Version:** \`${meta.version}\``,
    `- **Repository:** [${repoMeta.fullName}](${repoMeta.repoUrl})`,
    `- **Reviewed commit:** \`${commit}\``,
    `- **Entrypoint:** \`${meta.entrypoint}\``,
    `- **Schema:** ${meta.schemaPath ? `\`${meta.schemaPath}\`` : "_None_"}`,
    `- **Previews (${(meta.previewFiles ?? []).length}):** ${meta.previewFiles?.length ? meta.previewFiles.map((file) => `\`${file}\``).join(", ") : "_None_"}`,
    `- **License:** \`${meta.license}\``,
  ];

  if (kind === "submission") {
    lines.push(
      `- **Category:** ${submission.category}`,
      `- **Tags:** ${submission.tags.map((t) => `\`${t}\``).join(", ")}`,
    );
    if (submission.suggestedTag) {
      lines.push(`- **Suggested tag:** \`${submission.suggestedTag}\``);
    }
  }

  lines.push(
    `- **LaTeX packages (${meta.packages.length}):** ${meta.packages.length > 0 ? meta.packages.map((p) => `\`${p}\``).join(", ") : "_None_"}`,
    `- **Frontmatter fields (${meta.fields.length}):** ${meta.fields.length > 0 ? meta.fields.map((f) => `\`${f}\``).join(", ") : "_None_"}`,
    `- **Tier-3 shortcodes (${meta.shortcodes.length}):** ${meta.shortcodes.length > 0 ? meta.shortcodes.map((s) => `\`${s}\``).join(", ") : "_None_"}`,
    `- **Security baseline:** \`${baselineResult.outcome}\``,
  );

  if (templateResult.warnings.length > 0) {
    lines.push("", "### Recommendations", "");
    for (const w of templateResult.warnings) {
      lines.push(`- ${w}`);
    }
  }

  if (baselineResult.outcome === "needs-fixes") {
    lines.push(
      "",
      "Template structure passed, but the **Automated Security Baseline** found blocking issues (see report below). Resolve them before maintainer review.",
    );
  } else if (baselineResult.outcome === "review-required") {
    lines.push(
      "",
      "Template structure passed. The **Automated Security Baseline** flagged items for manual maintainer review before applying `approved-and-verified`.",
    );
  } else {
    lines.push(
      "",
      "All automated checks passed. A maintainer can now review the submission and apply the `approved-and-verified` label to publish this exact commit to `registry.json`.",
    );
  }

  return `${lines.join("\n")}\n`;
}

async function main() {
  const kind = process.env.SUBMISSION_KIND === "update" ? "update" : "submission";
  const issueTitle = process.env.ISSUE_TITLE || "";
  const issueBody = process.env.ISSUE_BODY || "";
  const token = process.env.GITHUB_TOKEN || "";

  const reportPath = process.env.VALIDATION_REPORT_PATH || "validation-report.md";
  const baselineReportPath = process.env.BASELINE_REPORT_PATH || "security-baseline-report.md";
  const metadataPath = process.env.VALIDATION_METADATA_PATH || "validation-metadata.json";

  let submission;
  try {
    submission = kind === "update"
      ? parseUpdateIssue({ title: issueTitle, body: issueBody })
      : parseSubmissionIssue({ title: issueTitle, body: issueBody });
  } catch (err) {
    if (err instanceof SubmissionFormatError) {
      await writeFile(reportPath, renderValidationFailure({ kind, errors: [err.message] }), "utf8");
      await writeGithubOutput({ validation_result: "needs-fixes", baseline_result: "skipped" });
      process.exit(1);
    }
    throw err;
  }

  const registry = await readRegistry();
  const { fullName, templateId } = submission.repository;

  const registryErrors = [];
  if (kind === "submission") {
    if (registry.retiredTemplateIds.includes(templateId)) {
      registryErrors.push(`Template ID \`${templateId}\` is retired and cannot be re-submitted.`);
    }
    if (registry.templates.some((t) => t.id === templateId)) {
      registryErrors.push(
        `Template \`${templateId}\` is already listed in \`registry.json\`. Use the **Update a listed template** form to publish a newer version.`,
      );
    }
  } else {
    const existing = registry.templates.find((t) => t.id === templateId);
    if (!existing) {
      registryErrors.push(
        `Template \`${templateId}\` is not currently listed in \`registry.json\`. Use the **Submit a template** form for new listings.`,
      );
    }
  }

  if (registryErrors.length > 0) {
    await writeFile(
      reportPath,
      renderValidationFailure({ kind, errors: registryErrors, repo: fullName, templateId }),
      "utf8",
    );
    await writeGithubOutput({ validation_result: "needs-fixes", baseline_result: "skipped" });
    process.exit(1);
  }

  let repoMeta;
  let commit;
  try {
    repoMeta = await fetchRepositoryMetadata(fullName, { token });
    if (repoMeta.isPrivate) {
      throw new SubmissionFormatError("repo-private", `Repository \`${fullName}\` must be public.`);
    }
    if (repoMeta.disabled) {
      throw new SubmissionFormatError("repo-disabled", `Repository \`${fullName}\` is disabled on GitHub.`);
    }
    if (repoMeta.archived) {
      throw new SubmissionFormatError("repo-archived", `Repository \`${fullName}\` is archived and cannot be published.`);
    }
    const targetRef = kind === "update" && submission.targetCommit
      ? submission.targetCommit
      : repoMeta.defaultBranch;
    commit = await fetchCommitSha(repoMeta.fullName, targetRef, { token });
  } catch (err) {
    if (err instanceof SubmissionFormatError) {
      await writeFile(
        reportPath,
        renderValidationFailure({ kind, errors: [err.message], repo: fullName, templateId }),
        "utf8",
      );
      await writeGithubOutput({ validation_result: "needs-fixes", baseline_result: "skipped" });
      process.exit(1);
    }
    if (err instanceof GitHubError && (err.code === "not-found" || err.code === "commit-not-found")) {
      await writeFile(
        reportPath,
        renderValidationFailure({
          kind,
          errors: [`Repository or target commit could not be found on GitHub (\`${fullName}\`). Confirm the repository is public and the commit exists.`],
          repo: fullName,
          templateId,
        }),
        "utf8",
      );
      await writeGithubOutput({ validation_result: "needs-fixes", baseline_result: "skipped" });
      process.exit(1);
    }
    throw err;
  }

  // Re-check canonical ID after redirect/case normalization from GitHub API
  if (repoMeta.templateId !== templateId) {
    await writeFile(
      reportPath,
      renderValidationFailure({
        kind,
        errors: [
          `Repository URL resolves to \`${repoMeta.fullName}\` (\`${repoMeta.templateId}\`), which differs from \`${fullName}\`. Update the Repository URL to the canonical location.`,
        ],
        repo: repoMeta.fullName,
        templateId: repoMeta.templateId,
      }),
      "utf8",
    );
    await writeGithubOutput({ validation_result: "needs-fixes", baseline_result: "skipped" });
    process.exit(1);
  }

  let snapshot;
  try {
    snapshot = await downloadRepositorySnapshot(repoMeta.fullName, commit, { token });
  } catch (err) {
    if (err instanceof GitHubError && (err.code === "unsafe-archive-entry" || err.code === "tarball-too-large")) {
      await writeFile(
        reportPath,
        renderValidationFailure({ kind, errors: [err.message], repo: repoMeta.fullName, templateId: repoMeta.templateId, commit }),
        "utf8",
      );
      await writeGithubOutput({ validation_result: "needs-fixes", baseline_result: "skipped" });
      process.exit(1);
    }
    throw err;
  }

  try {
    const templateResult = await validateTemplateDirectory(snapshot.dir, {
      requireReadme: true,
      requireLicense: true,
      repoLicense: repoMeta.license,
    });

    if (!templateResult.valid) {
      await writeFile(
        reportPath,
        renderValidationFailure({
          kind,
          errors: templateResult.errors,
          repo: repoMeta.fullName,
          templateId: repoMeta.templateId,
          commit,
        }),
        "utf8",
      );
      await writeGithubOutput({ validation_result: "needs-fixes", baseline_result: "skipped" });
      process.exit(1);
    }

    const baselineResult = await runSecurityBaseline(snapshot.dir, {
      schemaRaw: templateResult.schemaRaw,
      schemaPath: templateResult.metadata.schemaPath || "schema.json",
    });

    const validationMarkdown = renderValidationSuccess({
      kind,
      submission,
      repoMeta,
      commit,
      templateResult,
      baselineResult,
    });
    const baselineMarkdown = formatSecurityBaselineReport(baselineResult, {
      repo: repoMeta.fullName,
      templateId: repoMeta.templateId,
      commit,
    });

    await writeFile(reportPath, validationMarkdown, "utf8");
    await writeFile(baselineReportPath, baselineMarkdown, "utf8");
    await writeFile(
      metadataPath,
      `${JSON.stringify({
        kind,
        templateId: repoMeta.templateId,
        repo: repoMeta.fullName,
        commit,
        version: templateResult.metadata.version,
        baselineOutcome: baselineResult.outcome,
        evidenceSha256: baselineResult.evidenceSha256,
      }, null, 2)}\n`,
      "utf8",
    );

    await writeGithubOutput({
      validation_result: "validated",
      baseline_result: baselineResult.outcome,
      template_id: repoMeta.templateId,
      commit,
    });
  } finally {
    await snapshot.cleanup();
  }
}

main().catch(async (err) => {
  console.error(err);
  process.exit(2);
});
