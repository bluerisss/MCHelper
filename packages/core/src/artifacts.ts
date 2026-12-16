import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** Filesystem-safe timestamp, e.g. `2026-12-16T08-22-23-118Z`. */
export const fileTimestamp = (date = new Date()): string => date.toISOString().replace(/[:.]/g, "-");

const SLUG_PATTERN = /[^a-z0-9._-]+/gi;

export const slugify = (name: string): string =>
  name.trim().replace(SLUG_PATTERN, "-").replace(/^-+|-+$/g, "").toLowerCase() || "unnamed";

export interface ArtifactLayout {
  readonly root: string;
  readonly screenshots: string;
  readonly metadata: string;
  readonly reports: string;
}

export const artifactLayout = (root: string): ArtifactLayout => ({
  root,
  screenshots: join(root, "screenshots"),
  metadata: join(root, "metadata"),
  reports: join(root, "reports"),
});

export const ensureArtifactDirs = async (root: string): Promise<ArtifactLayout> => {
  const layout = artifactLayout(root);
  await Promise.all([
    mkdir(layout.screenshots, { recursive: true }),
    mkdir(layout.metadata, { recursive: true }),
    mkdir(layout.reports, { recursive: true }),
  ]);
  return layout;
};

/** Writes pretty-printed JSON metadata and returns the path written. */
export const writeJson = async (path: string, data: unknown): Promise<string> => {
  await writeFile(path, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  return path;
};

export const screenshotFileName = (name: string, timestamp = fileTimestamp()): string =>
  `${slugify(name)}__${timestamp}.png`;
