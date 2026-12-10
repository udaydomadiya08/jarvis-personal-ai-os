/**
 * Teachable Skills (~/JarvisVault/50-Skills/<slug>/SKILL.md).
 * Lets Uday say "remember how to do this" so SUNDAY saves reusable workflows.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function getSkillsRoot() {
  const vaultRoot = process.env.JARVIS_VAULT_DIR || path.join(os.homedir(), "JarvisVault");
  const dir = path.join(vaultRoot, "50-Skills");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function slugify(name) {
  return String(name || "skill")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "skill";
}

export function listSkills() {
  const root = getSkillsRoot();
  const entries = fs.readdirSync(root, { withFileTypes: true });
  const skills = [];
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const skillFile = path.join(root, ent.name, "SKILL.md");
    if (!fs.existsSync(skillFile)) continue;
    const raw = fs.readFileSync(skillFile, "utf8");
    const nameMatch = raw.match(/^#\s+(.+)$/m);
    const descMatch = raw.match(/^description:\s*(.+)$/im);
    skills.push({
      slug: ent.name,
      name: (nameMatch?.[1] || ent.name).trim(),
      description: (descMatch?.[1] || "").trim(),
      path: skillFile,
      content: raw,
    });
  }
  return skills;
}

export function saveSkill({ name, description = "", steps = "" } = {}) {
  const cleanName = String(name || "").trim();
  if (!cleanName) return { ok: false, reason: "Skill name is required." };
  const slug = slugify(cleanName);
  const dir = path.join(getSkillsRoot(), slug);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "SKILL.md");
  const body = [
    `# ${cleanName}`,
    "",
    `description: ${String(description || cleanName).trim()}`,
    `updated: ${new Date().toISOString()}`,
    "",
    "## Steps",
    String(steps || "").trim() || "- Follow the workflow Uday demonstrated.",
    "",
  ].join("\n");
  fs.writeFileSync(file, body, "utf8");
  return { ok: true, slug, name: cleanName, path: file };
}

export function deleteSkill(nameOrSlug) {
  const slug = slugify(nameOrSlug);
  const dir = path.join(getSkillsRoot(), slug);
  if (!fs.existsSync(dir)) return { ok: false, reason: `Skill not found: ${slug}` };
  fs.rmSync(dir, { recursive: true, force: true });
  return { ok: true, slug };
}

export function buildSkillsIndexText() {
  const skills = listSkills();
  if (skills.length === 0) return "";
  return skills
    .slice(0, 15)
    .map((s) => `- ${s.name}: ${s.description || "(saved workflow)"}`)
    .join("\n");
}
