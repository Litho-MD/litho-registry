# Submitting a Litho Template

This guide describes everything required for a public GitHub repository to pass automated validation and be listed in `registry.json`.

## 1. Template Identity

Every Litho template is uniquely identified by its canonical GitHub reverse-DNS ID derived from the repository URL:

```text
https://github.com/<owner>/<repo>  ->  io.github.<owner>.<repo>   (lowercased)
```

For example, `https://github.com/Litho-MD/template-uet-thesis` becomes `io.github.litho-md.template-uet-thesis`.

## 2. Required Repository Files

| Path | Required | Notes |
| --- | --- | --- |
| `manifest.json` | Yes | Must match [`schemas/manifest.schema.json`](schemas/manifest.schema.json) (`name`, semver `version`, `description`, optional `schema`, no extra keys). |
| `template/main.tex` or `main.tex` | Yes | Declarative LaTeX entrypoint containing the `{{body}}` insertion hook. |
| `README.md` | Yes | Documentation covering supported fields, shortcodes, usage, and preview/examples. |
| `LICENSE` | Yes | Standard license file (e.g. `LICENSE`, `LICENSE.md`, or GitHub-detected license). |
| `schema.json` | Optional | Frontmatter `fields`, Tier-3 `shortcodes`, and optional `packages`; must match [`schemas/schema.schema.json`](schemas/schema.schema.json). |
| `preview.png` | Recommended | Rendered page-1 preview image (`.png`, `.jpg`/`.jpeg`, or `.webp`, up to 10 MB). |
| `preview-2.png`, `preview-3.png`, … | Optional | Additional rendered page previews, numbered in order. Up to 6 frames total; same formats and size limit as `preview.png`. |
| `examples/*.md` | Recommended | Sample Litho Markdown document(s) demonstrating the template. |

### Multiple previews

`preview.png` stays the primary thumbnail. Add `preview-2.png`, `preview-3.png`, etc. for extra pages (up to 6 frames). On approval, every detected frame is pinned to the reviewed commit SHA in `registry.json` as one ordered `previewImages` array, starting with page 1. Invalid images, oversized files, and symlinks escaping the repository root are rejected by validation.

### Example `manifest.json`

```json
{
  "$schema": "https://raw.githubusercontent.com/Litho-MD/litho-registry/main/schemas/manifest.schema.json",
  "name": "My Technical Report",
  "version": "1.0.0",
  "description": "Clean technical report template with callouts and syntax-highlighted code."
}
```

## 3. Automated Security Baseline

Every `.tex`, `.sty`, `.cls` file and every `schema.json` template string (`shortcodes.*.latex_template`, `fields.*.item_template`, `fields.*.separator`) is statically scanned without executing code:

- **Forbidden LaTeX primitives (blocking)**: `\write18`, `\ShellEscape`, piped `\input{|...}` / `\include{|...}`, arbitrary file I/O (`\openin`, `\openout`, `\newwrite`, `\newread`), arbitrary Lua (`\directlua`, `\latelua`), and dynamic `\catcode` mutation.
- **Vetted CTAN package allowlist (blocking)**: All `\usepackage{...}` declarations and `schema.json` `packages` must belong to Litho's vetted package allowlist (see `VETTED_PACKAGES` in [`scripts/security-baseline.mjs`](scripts/security-baseline.mjs), mirrored from `Litho-MD/litho`).
- **Path safety (blocking)**: Symlinks or paths escaping the repository root are rejected.
- **Executable/script files (review-required)**: Bundled scripts or binaries (e.g. `.sh`, `.py`, `.js`, `.ps1`, `.exe`) flag the submission with `security-review-required` for manual maintainer inspection.

## 4. Taxonomy

When filling out the [submission form](https://github.com/Litho-MD/litho-registry/issues/new?template=submit-template.yml):

- Choose **1 Category** from the dropdown list.
- Choose **1 to 4 Tags** from the dropdown list (submissions with more than 4 tags are rejected).
- Optionally suggest a missing tag in the **Suggest a missing tag** field for maintainer consideration.

## 5. Review & Publication Lifecycle

| Label | Meaning |
| --- | --- |
| `submission` | New template listing submission. |
| `template-update` | Request to publish a newer verified commit for a listed template. |
| `validated` | Automated manifest, schema, and layout checks passed. |
| `needs-fixes` | Issue form or template validation failed; edit the issue or push fixes and re-edit to re-run. |
| `security-needs-fixes` | Static security baseline found forbidden primitives, unvetted packages, or path escapes. |
| `security-review-required` | Static security baseline found non-blocking items needing maintainer attention. |
| `approved-and-verified` | Applied by a maintainer to trigger exact-commit re-verification and publication to `registry.json`. |
| `listed` | Published in `registry.json` (issue closed as completed). |
