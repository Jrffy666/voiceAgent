import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";

const distRoot = resolve("dist");
const requiredFiles = [join(distRoot, "index.html")];
const textExtensions = new Set([".css", ".html", ".js", ".json"]);
const forbiddenPatterns = [
  { label: "browser-side backend API key", pattern: /VITE_BACKEND_API_KEY|X-API-Key/i },
  { label: "example backend secret", pattern: /change-me-for-staging-or-production/i },
  { label: "local backend URL", pattern: /https?:\/\/(?:127\.0\.0\.1|localhost):3000/i },
  { label: "local inference URL", pattern: /https?:\/\/(?:127\.0\.0\.1|localhost):800[1-3]/i },
];

for (const filePath of requiredFiles) {
  if (!existsSync(filePath)) {
    throw new Error(`Missing production build output: ${relative(process.cwd(), filePath)}`);
  }
}

function listFiles(directory) {
  return readdirSync(directory).flatMap((entry) => {
    const filePath = join(directory, entry);
    return statSync(filePath).isDirectory() ? listFiles(filePath) : [filePath];
  });
}

const violations = [];
for (const filePath of listFiles(distRoot)) {
  if (!textExtensions.has(extname(filePath))) {
    continue;
  }
  const content = readFileSync(filePath, "utf8");
  for (const { label, pattern } of forbiddenPatterns) {
    if (pattern.test(content)) {
      violations.push(`${relative(distRoot, filePath)}: ${label}`);
    }
  }
}

if (violations.length > 0) {
  throw new Error(`Unsafe production bundle:\n${violations.map((item) => `- ${item}`).join("\n")}`);
}

console.log("Production bundle verification passed.");
