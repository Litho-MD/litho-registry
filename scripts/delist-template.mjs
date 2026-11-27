import { delistTemplateEntry, readRegistry, writeRegistry } from "./registry.mjs";

async function main() {
  const templateId = String(process.env.TEMPLATE_ID || "").trim().toLowerCase();
  const retireId = process.env.RETIRE_ID !== "false";

  if (!templateId) {
    console.error("TEMPLATE_ID is required.");
    process.exit(1);
  }

  const registry = await readRegistry();
  const updated = delistTemplateEntry(registry, templateId, { retireId });
  await writeRegistry(updated);
  console.log(`Delisted ${templateId} (retired=${retireId}).`);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
