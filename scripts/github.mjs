import { execFile } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const REPO_RE = /^[A-Za-z0-9_.-]{1,100}$/;
const SHA_RE = /^[0-9a-f]{40}$/i;
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_TARBALL_BYTES = 50 * 1024 * 1024;

export class GitHubError extends Error {
  constructor(code, message, status = 0) {
    super(message);
    this.name = "GitHubError";
    this.code = code;
    this.status = status;
  }
}

/**
 * Parse a public GitHub repository URL or `owner/repo` slug into canonical identifiers.
 */
export function parseGitHubRepository(rawInput) {
  const value = String(rawInput || "").trim();
  if (!value) {
    throw new GitHubError("invalid-repository-url", "Repository URL is required.");
  }

  let owner;
  let repo;

  if (/^https?:\/\//i.test(value)) {
    let url;
    try {
      url = new URL(value);
    } catch {
      throw new GitHubError("invalid-repository-url", `Invalid repository URL: "${value}".`);
    }
    if (url.protocol !== "https:") {
      throw new GitHubError("invalid-repository-url", "Repository URL must use https://.");
    }
    if (url.hostname.toLowerCase() !== "github.com") {
      throw new GitHubError("invalid-repository-url", "Repository URL must point to https://github.com/<owner>/<repo>.");
    }
    if (url.search || url.hash || url.username || url.password) {
      throw new GitHubError("invalid-repository-url", "Repository URL must not include query strings, fragments, or credentials.");
    }
    const parts = url.pathname.replace(/^\/+|\/+$/g, "").split("/").filter(Boolean);
    if (parts.length !== 2) {
      throw new GitHubError("invalid-repository-url", "Repository URL must have the exact form https://github.com/<owner>/<repo>.");
    }
    [owner, repo] = parts;
  } else {
    const parts = value.replace(/^\/+|\/+$/g, "").split("/");
    if (parts.length !== 2) {
      throw new GitHubError("invalid-repository-url", "Repository must be a GitHub URL (https://github.com/<owner>/<repo>).");
    }
    [owner, repo] = parts;
  }

  repo = repo.replace(/\.git$/i, "");
  if (!OWNER_RE.test(owner) || !REPO_RE.test(repo) || repo === "." || repo === "..") {
    throw new GitHubError("invalid-repository-url", `Invalid GitHub owner/repo name: "${owner}/${repo}".`);
  }

  const fullName = `${owner}/${repo}`;
  return {
    owner,
    repo,
    fullName,
    repoUrl: `https://github.com/${fullName}`,
    templateId: `io.github.${owner.toLowerCase()}.${repo.toLowerCase()}`,
  };
}

export function isValidCommitSha(sha) {
  return typeof sha === "string" && SHA_RE.test(sha.trim());
}

export async function githubApi(endpoint, { token = process.env.GITHUB_TOKEN || "", method = "GET", body = null, accept = "application/vnd.github+json" } = {}) {
  const url = endpoint.startsWith("https://")
    ? endpoint
    : `https://api.github.com/${endpoint.replace(/^\/+/, "")}`;

  const headers = {
    Accept: accept,
    "User-Agent": "litho-registry",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (body !== null) {
    headers["Content-Type"] = "application/json";
  }

  let response;
  try {
    response = await fetch(url, {
      method,
      headers,
      body: body !== null ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
    });
  } catch (err) {
    throw new GitHubError("github-network-error", `GitHub API request failed: ${err.message}`);
  }

  const text = await response.text();
  let json = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }

  if (!response.ok) {
    const apiMessage = json?.message || response.statusText || "Unknown GitHub API error";
    const code = response.status === 404
      ? "not-found"
      : response.status === 403 && response.headers.get("x-ratelimit-remaining") === "0"
        ? "rate-limit-exhausted"
        : "github-api-error";
    throw new GitHubError(code, `GitHub API ${response.status} for ${endpoint}: ${apiMessage}`, response.status);
  }

  return json;
}

export async function fetchRepositoryMetadata(fullName, { token } = {}) {
  const data = await githubApi(`repos/${fullName}`, { token });
  if (!data || typeof data !== "object" || typeof data.full_name !== "string") {
    throw new GitHubError("invalid-repository-response", `Unexpected GitHub API response for ${fullName}.`);
  }
  return {
    fullName: data.full_name,
    owner: data.owner?.login || fullName.split("/")[0],
    repo: data.name || fullName.split("/")[1],
    repoUrl: `https://github.com/${data.full_name}`,
    templateId: `io.github.${(data.owner?.login || fullName.split("/")[0]).toLowerCase()}.${(data.name || fullName.split("/")[1]).toLowerCase()}`,
    isPrivate: Boolean(data.private),
    archived: Boolean(data.archived),
    disabled: Boolean(data.disabled),
    defaultBranch: String(data.default_branch || "main"),
    stars: Number.isInteger(data.stargazers_count) ? data.stargazers_count : 0,
    license: data.license?.spdx_id && data.license.spdx_id !== "NOASSERTION" ? data.license.spdx_id : null,
    description: typeof data.description === "string" ? data.description : "",
  };
}

export async function fetchCommitSha(fullName, ref, { token } = {}) {
  const data = await githubApi(`repos/${fullName}/commits/${encodeURIComponent(ref)}`, { token });
  if (!data || !isValidCommitSha(data.sha)) {
    throw new GitHubError("commit-not-found", `Could not resolve commit "${ref}" in ${fullName}.`);
  }
  return data.sha.toLowerCase();
}

export async function getCollaboratorPermission(registryRepo, username, { token } = {}) {
  const data = await githubApi(
    `repos/${registryRepo}/collaborators/${encodeURIComponent(username)}/permission`,
    { token },
  );
  return String(data?.permission || "none").toLowerCase();
}

export async function fetchIssue(registryRepo, issueNumber, { token } = {}) {
  return githubApi(`repos/${registryRepo}/issues/${issueNumber}`, { token });
}

export async function fetchIssueComments(registryRepo, issueNumber, { token } = {}) {
  const all = [];
  for (let page = 1; page <= 10; page += 1) {
    const batch = await githubApi(
      `repos/${registryRepo}/issues/${issueNumber}/comments?per_page=100&page=${page}`,
      { token },
    );
    if (!Array.isArray(batch)) {
      throw new GitHubError("invalid-comments-response", "Unexpected comments response from GitHub API.");
    }
    all.push(...batch);
    if (batch.length < 100) {
      break;
    }
  }
  return all;
}

/**
 * Safely download and extract a repository snapshot at an exact commit SHA via GitHub tarball API.
 * Rejects archives containing symlinks, hardlinks, absolute paths, or `..` traversal BEFORE extraction.
 */
export async function downloadRepositorySnapshot(fullName, commitSha, { token = process.env.GITHUB_TOKEN || "" } = {}) {
  if (!isValidCommitSha(commitSha)) {
    throw new GitHubError("invalid-commit-sha", `Expected a 40-character commit SHA, got "${commitSha}".`);
  }

  const url = `https://api.github.com/repos/${fullName}/tarball/${commitSha}`;
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "litho-registry",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  let response;
  try {
    response = await fetch(url, {
      headers,
      redirect: "follow",
      signal: AbortSignal.timeout(30_000),
    });
  } catch (err) {
    throw new GitHubError("tarball-download-failed", `Failed to download tarball for ${fullName}@${commitSha}: ${err.message}`);
  }

  if (!response.ok) {
    throw new GitHubError(
      "tarball-download-failed",
      `Failed to download tarball for ${fullName}@${commitSha}: HTTP ${response.status}`,
      response.status,
    );
  }

  const arrayBuffer = await response.arrayBuffer();
  if (arrayBuffer.byteLength > MAX_TARBALL_BYTES) {
    throw new GitHubError(
      "tarball-too-large",
      `Repository snapshot exceeds ${MAX_TARBALL_BYTES / (1024 * 1024)} MB limit.`,
    );
  }

  const workDir = join(tmpdir(), `litho-reg-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`);
  const tarballPath = join(workDir, "snapshot.tar.gz");
  const extractDir = join(workDir, "repo");
  await mkdir(extractDir, { recursive: true });
  await writeFile(tarballPath, Buffer.from(arrayBuffer));

  try {
    // Inspect archive entries before extraction to block symlinks, hardlinks, and traversal.
    const { stdout } = await execFileAsync("tar", ["-tvzf", tarballPath], { maxBuffer: 16 * 1024 * 1024 });
    for (const line of stdout.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const modeChar = line[0];
      // Allow regular files ('-'), directories ('d'), and PAX headers ('g'/'x' if shown).
      if (modeChar === "l" || modeChar === "h") {
        throw new GitHubError("unsafe-archive-entry", "Repository snapshot contains symbolic or hard links, which are not permitted.");
      }
      if (modeChar !== "-" && modeChar !== "d") {
        throw new GitHubError("unsafe-archive-entry", `Repository snapshot contains unsupported archive entry type (${modeChar}).`);
      }
      // Extract path portion after the timestamp column
      const match = line.match(/\d{2}:\d{2}\s+(.+)$/);
      const entryPath = match ? match[1] : "";
      if (entryPath.startsWith("/") || entryPath.split("/").includes("..")) {
        throw new GitHubError("unsafe-archive-entry", `Repository snapshot contains unsafe path: "${entryPath}".`);
      }
    }

    await execFileAsync("tar", [
      "-xzf",
      tarballPath,
      "--strip-components=1",
      "--no-same-owner",
      "--no-same-permissions",
      "-C",
      extractDir,
    ]);

    return {
      dir: extractDir,
      cleanup: () => rm(workDir, { recursive: true, force: true }),
    };
  } catch (err) {
    await rm(workDir, { recursive: true, force: true });
    throw err;
  }
}
