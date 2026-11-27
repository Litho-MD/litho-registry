import { fetchRepositoryMetadata } from "./github.mjs";
import { readRegistry, writeRegistry } from "./registry.mjs";

async function main() {
  const token = process.env.GITHUB_TOKEN || "";
  const registry = await readRegistry();

  if (registry.templates.length === 0) {
    console.log("No templates listed in registry.json; nothing to refresh.");
    return;
  }

  let changed = false;
  const refreshed = [];

  for (const tpl of registry.templates) {
    try {
      const meta = await fetchRepositoryMetadata(tpl.repo, { token });
      const next = {
        ...tpl,
        stars: meta.stars,
        archived: meta.archived,
        defaultBranch: meta.defaultBranch,
        license: meta.license || tpl.license,
      };
      if (
        next.stars !== tpl.stars
        || next.archived !== tpl.archived
        || next.defaultBranch !== tpl.defaultBranch
        || next.license !== tpl.license
      ) {
        changed = true;
      }
      refreshed.push(next);
    } catch (err) {
      console.warn(`Warning: could not refresh ${tpl.id} (${tpl.repo}): ${err.message}`);
      refreshed.push(tpl);
    }
  }

  if (!changed) {
    console.log(`Checked ${registry.templates.length} template(s); metadata unchanged.`);
    return;
  }

  await writeRegistry({
    ...registry,
    updatedAt: new Date().toISOString(),
    templates: refreshed,
  });
  console.log(`Refreshed metadata for ${registry.templates.length} template(s).`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
