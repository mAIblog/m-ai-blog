import { DomainError } from '@m-ai-blog/core';

// Public GitHub repositories in zenn-cli layout, fetched as one zip archive.

const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO_RE = /^[A-Za-z0-9_.-]{1,100}$/;
const BRANCH_RE = /^[A-Za-z0-9._/-]{1,200}$/;

export interface GithubSource {
  owner: string;
  repo: string;
  branch: string | null;
  /** Archive URL (github.com redirects the default branch archive to codeload.github.com). */
  archiveUrl: string;
  /** Shown in the preview and the audit log. */
  label: string;
}

const invalid = (message: string) =>
  new DomainError('validation', message, { reason: 'invalid_github_url' });

function checkBranch(branch: string): string {
  const value = branch.trim();
  if (
    !BRANCH_RE.test(value) ||
    value.startsWith('/') ||
    value.endsWith('/') ||
    value.endsWith('.lock') ||
    value.split('/').some((s) => s === '' || s === '.' || s === '..')
  ) {
    throw invalid('invalid branch name');
  }
  return value;
}

/** https://github.com/<owner>/<repo>[.git][/tree/<branch>]; other hosts are refused. */
export function parseGithubUrl(input: string, branch?: string | null): GithubSource {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw invalid('enter the URL of a GitHub repository (https://github.com/owner/repo)');
  }
  if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== 'github.com' || url.port) {
    throw invalid('only repositories on https://github.com can be imported');
  }
  if (url.username || url.password) throw invalid('URLs with credentials are not allowed');
  const parts = url.pathname.split('/').filter(Boolean);
  const owner = parts[0] ?? '';
  const repo = (parts[1] ?? '').replace(/\.git$/, '');
  if (!OWNER_RE.test(owner) || !REPO_RE.test(repo) || repo === '.' || repo === '..') {
    throw invalid('enter the URL of a GitHub repository (https://github.com/owner/repo)');
  }
  let ref: string | null = branch?.trim() ? checkBranch(branch) : null;
  if (!ref && parts[2] === 'tree' && parts.length > 3) ref = checkBranch(parts.slice(3).join('/'));
  else if (parts.length > 2 && !(parts[2] === 'tree')) {
    throw invalid('enter the URL of the repository itself, not of a file in it');
  }
  const encodedRef = ref?.split('/').map(encodeURIComponent).join('/');
  return {
    owner,
    repo,
    branch: ref,
    archiveUrl: encodedRef
      ? `https://codeload.github.com/${owner}/${repo}/zip/refs/heads/${encodedRef}`
      : `https://github.com/${owner}/${repo}/archive/HEAD.zip`,
    label: `github.com/${owner}/${repo}${ref ? `@${ref}` : ''}`,
  };
}
