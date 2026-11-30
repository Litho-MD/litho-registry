<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://lithomd.tech/api/svg/banner.svg?title=Litho%20Template%20Registry&amp;tagline=Curated%20declarative%20LaTeX%20templates&amp;kicker=REGISTRY&amp;theme=dark">
    <source media="(prefers-color-scheme: light)" srcset="https://lithomd.tech/api/svg/banner.svg?title=Litho%20Template%20Registry&amp;tagline=Curated%20declarative%20LaTeX%20templates&amp;kicker=REGISTRY">
    <img src="https://lithomd.tech/api/svg/banner.svg?title=Litho%20Template%20Registry&amp;tagline=Curated%20declarative%20LaTeX%20templates&amp;kicker=REGISTRY" alt="Litho Template Registry — Curated declarative LaTeX templates">
  </picture>
</p>

<p align="center">
  <a href="https://lithomd.tech"><picture><source media="(prefers-color-scheme: dark)" srcset="https://lithomd.tech/api/svg/button.svg?label=Website&amp;num=01&amp;theme=dark"><img src="https://lithomd.tech/api/svg/button.svg?label=Website&amp;num=01" alt="Litho Website"></picture></a>
  <a href="https://docs.lithomd.tech"><picture><source media="(prefers-color-scheme: dark)" srcset="https://lithomd.tech/api/svg/button.svg?label=Docs&amp;num=02&amp;theme=dark"><img src="https://lithomd.tech/api/svg/button.svg?label=Docs&amp;num=02" alt="Litho Docs"></picture></a>
  <a href="https://editor.lithomd.tech"><picture><source media="(prefers-color-scheme: dark)" srcset="https://lithomd.tech/api/svg/button.svg?label=Editor&amp;num=03&amp;theme=dark"><img src="https://lithomd.tech/api/svg/button.svg?label=Editor&amp;num=03" alt="Litho Editor"></picture></a>
  <a href="https://download.lithomd.tech"><picture><source media="(prefers-color-scheme: dark)" srcset="https://lithomd.tech/api/svg/button.svg?label=Download&amp;num=04&amp;theme=dark"><img src="https://lithomd.tech/api/svg/button.svg?label=Download&amp;num=04" alt="Litho Download"></picture></a>
  <a href="https://marketplace.lithomd.tech"><picture><source media="(prefers-color-scheme: dark)" srcset="https://lithomd.tech/api/svg/button.svg?label=Marketplace&amp;num=05&amp;theme=dark"><img src="https://lithomd.tech/api/svg/button.svg?label=Marketplace&amp;num=05" alt="Litho Marketplace"></picture></a>
</p>

Curated JSON registry (`registry.json`) and automated GitHub issue submission workflows for [Litho](https://lithomd.tech) declarative LaTeX templates.

This repository intentionally stores **only the machine-readable JSON registry** (no website). The marketplace UI lives in [`Litho-MD/litho-web`](https://github.com/Litho-MD/litho-web) (`marketplace.lithomd.tech`), and the Litho CLI, editor, and MCP server consume `registry.json` directly.

## Consume the Registry

Fetch the raw JSON index directly from GitHub:

```text
https://raw.githubusercontent.com/Litho-MD/litho-registry/main/registry.json
```

Each entry in `templates` is identified by its canonical GitHub reverse-DNS ID (`io.github.<owner>.<repo>`), pinned to the exact verified commit SHA, and conforms to [`schemas/registry.schema.json`](schemas/registry.schema.json).

## Submit a Template

Keep your template code, releases, and documentation in your own public GitHub repository, then open a [Template Submission issue](https://github.com/Litho-MD/litho-registry/issues/new?template=submit-template.yml).

1. **Automated Validation & Security Baseline**: Opening or editing a submission triggers automated validation of your repository layout, `manifest.json`, optional `schema.json`, `{{body}}` hook, license, README, preview images (`preview.png` plus optional numbered extras), and a static LaTeX security scan (vetted CTAN package allowlist + forbidden primitive scanner matching `Litho-MD/litho`).
2. **Maintainer Review & Approval**: Once validation passes (`validated` label) and there are no blocking security findings, a maintainer reviews the report and applies the `approved-and-verified` label.
3. **Exact-Commit Publication**: The approval workflow verifies maintainer permissions, confirms the issue and upstream commit have not changed since validation, re-runs validation and the security scan on that exact commit SHA, updates `registry.json`, runs the test suite, commits to `main`, adds the `listed` label, and closes the issue.

See [`SUBMISSION.md`](SUBMISSION.md) for the complete template package checklist and vetted package list.

## Update a Listed Template

To publish a newer commit or version of an already-listed template, open an [Update Template issue](https://github.com/Litho-MD/litho-registry/issues/new?template=update-template.yml). The current listing stays pinned to its last verified commit until the target commit passes validation, security checks, and `approved-and-verified` maintainer approval.

## Maintenance Workflows

- **`route-issue-automation.yml`**: Routes `[Template]:` / `[Update]:` issues and `approved-and-verified` label events to the appropriate reusable workflow.
- **`validate-submission.yml`**: Validates submissions/updates in a read-only job, then posts comments and updates labels in a separate least-privilege job.
- **`approve-submission.yml`**: Re-verifies permissions, issue integrity, exact commit SHA, and security baseline before committing an updated `registry.json` to `main`.
- **`refresh-registry.yml`**: Daily scheduled (and manually dispatchable) refresh of GitHub repository metadata (`stars`, `archived`, `defaultBranch`) without altering pinned verified commits.
- **`delist-template.yml`**: Manual workflow to remove a template from `registry.json` and optionally add its ID to `retiredTemplateIds`.
- **`provision-labels.yml`**: Manual workflow to create or repair all required repository labels.
- **`verify.yml`**: Runs `npm test` and checks `registry.json` on pull requests and pushes.

## Local Development

Requires Node.js >= 22 (zero external dependencies):

```bash
npm test
npm run validate:registry
```

## Security Notice

Community templates are maintained by third parties in independent repositories. Automated checks scan the exact submitted commit for forbidden TeX primitives and unvetted packages, and maintainers review listings before publication, but listing is not an endorsement or guarantee. Review template source files before using them outside a sandboxed compiler.

## Credits

Issue-driven submission, exact-commit verification, and registry architecture inspired by [the Omarchy plugin registry](https://plugins.omarchy.org/) ([source](https://github.com/omacom/omarchy-plugin-marketplace)).

## License

[MIT](LICENSE)
