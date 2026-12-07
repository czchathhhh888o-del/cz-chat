import fs from 'fs';
import sodium from 'libsodium-wrappers';
import { collectProjectFiles } from './exportZip';
import { getOrCreateSigningInfo } from './keystoreManager';

interface GitHubPushOptions {
  token: string;
  repoName: string;
  isPrivate: boolean;
  rootDir: string;
}

export interface GitHubPushResult {
  owner: string;
  repo: string;
  branch: string;
  repoUrl: string;
  actionsUrl: string;
  filesUploaded: number;
  workflowDispatched: boolean;
  sha1: string;
  sha256: string;
  signingSynced: boolean;
}

async function ghFetch<T>(
  url: string,
  token: string,
  init: RequestInit = {}
): Promise<{ status: number; data: T }> {
  const res = await fetch(url, {
    ...init,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'CZ-Chat-Builder',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  let data = {} as T;
  if (text) {
    try {
      data = JSON.parse(text) as T;
    } catch {
      data = { message: text } as T;
    }
  }
  return { status: res.status, data };
}

async function syncGitHubSigningSecrets(
  owner: string,
  repoName: string,
  token: string,
  rootDir: string
): Promise<{ sha1: string; sha256: string; synced: boolean }> {
  const signing = getOrCreateSigningInfo(rootDir);
  try {
    const keyRes = await ghFetch<{ key_id?: string; key?: string }>(
      `https://api.github.com/repos/${owner}/${repoName}/actions/secrets/public-key`,
      token
    );
    if (keyRes.status >= 400 || !keyRes.data.key || !keyRes.data.key_id) {
      return { sha1: signing.sha1, sha256: signing.sha256, synced: false };
    }

    await sodium.ready;
    const binKey = sodium.from_base64(
      keyRes.data.key,
      sodium.base64_variants.ORIGINAL
    );

    const secretsMap: Record<string, string> = {
      ANDROID_KEYSTORE_BASE64: signing.keystoreBase64,
      ANDROID_KEYSTORE_PASSWORD: signing.password,
      ANDROID_KEY_ALIAS: signing.alias,
      ANDROID_KEY_PASSWORD: signing.password,
    };

    for (const [name, value] of Object.entries(secretsMap)) {
      const binSec = sodium.from_string(value);
      const encryptedBytes = sodium.crypto_box_seal(binSec, binKey);
      const encryptedValue = sodium.to_base64(
        encryptedBytes,
        sodium.base64_variants.ORIGINAL
      );
      await ghFetch(
        `https://api.github.com/repos/${owner}/${repoName}/actions/secrets/${name}`,
        token,
        {
          method: 'PUT',
          body: JSON.stringify({
            encrypted_value: encryptedValue,
            key_id: keyRes.data.key_id,
          }),
        }
      );
    }
    return { sha1: signing.sha1, sha256: signing.sha256, synced: true };
  } catch {
    return { sha1: signing.sha1, sha256: signing.sha256, synced: false };
  }
}

export async function pushProjectToGitHub(
  options: GitHubPushOptions
): Promise<GitHubPushResult> {
  const token = options.token.trim();
  const repoName = (options.repoName.trim() || 'cz-chat').replace(/[^a-zA-Z0-9._-]/g, '-');
  if (!token) {
    throw new Error('Please paste your GitHub token first.');
  }

  // 1. Identify authenticated GitHub user
  const userRes = await ghFetch<{ login?: string; message?: string }>(
    'https://api.github.com/user',
    token
  );
  if (userRes.status === 401 || !userRes.data.login) {
    throw new Error('Invalid or expired GitHub token. Please generate a new token and try again.');
  }
  const owner = userRes.data.login;

  // 2. Ensure repository exists
  let defaultBranch = 'main';
  const existingRepo = await ghFetch<{ default_branch?: string; message?: string }>(
    `https://api.github.com/repos/${owner}/${repoName}`,
    token
  );

  if (existingRepo.status === 404) {
    const createRepo = await ghFetch<{ default_branch?: string; message?: string }>(
      'https://api.github.com/user/repos',
      token,
      {
        method: 'POST',
        body: JSON.stringify({
          name: repoName,
          description: 'CZ Chat — Mobile Messenger & Voice/Video Calling App',
          private: options.isPrivate,
          auto_init: true,
        }),
      }
    );
    if (createRepo.status >= 400) {
      throw new Error(
        createRepo.data.message || 'Could not create repository. Check that the "repo" permission is enabled on your token.'
      );
    }
    defaultBranch = createRepo.data.default_branch || 'main';
  } else if (existingRepo.status >= 400) {
    throw new Error(existingRepo.data.message || 'Unable to access GitHub repository.');
  } else {
    defaultBranch = existingRepo.data.default_branch || 'main';
  }

  // 3. Ensure default branch has at least one commit (handles empty repos)
  let branchRef = await ghFetch<{ object?: { sha?: string }; message?: string }>(
    `https://api.github.com/repos/${owner}/${repoName}/git/ref/heads/${defaultBranch}`,
    token
  );

  if (branchRef.status === 404 || branchRef.status === 409 || !branchRef.data.object?.sha) {
    const initReadme = await ghFetch<{ content?: unknown; message?: string }>(
      `https://api.github.com/repos/${owner}/${repoName}/contents/README.md`,
      token,
      {
        method: 'PUT',
        body: JSON.stringify({
          message: 'Initialize repository for CZ Chat',
          content: Buffer.from('# CZ Chat\n').toString('base64'),
          branch: defaultBranch,
        }),
      }
    );
    if (initReadme.status >= 400) {
      throw new Error(
        initReadme.data.message || 'Could not initialize repository branch.'
      );
    }
    branchRef = await ghFetch<{ object?: { sha?: string } }>(
      `https://api.github.com/repos/${owner}/${repoName}/git/ref/heads/${defaultBranch}`,
      token
    );
  }

  const baseCommitSha = branchRef.data.object?.sha;
  if (!baseCommitSha) {
    throw new Error('Could not resolve target branch commit.');
  }

  // 4. Sync persistent release signing keystore secrets BEFORE pushing workflow
  const signingSync = await syncGitHubSigningSecrets(
    owner,
    repoName,
    token,
    options.rootDir
  );

  // 5. Upload all project files as Git blobs in safe parallel batches
  const files = collectProjectFiles(options.rootDir);
  const treeItems: Array<{
    path: string;
    mode: '100644' | '100755';
    type: 'blob';
    sha: string;
  }> = [];

  const BATCH_SIZE = 8;
  for (let i = 0; i < files.length; i += BATCH_SIZE) {
    const batch = files.slice(i, i + BATCH_SIZE);
    const uploaded = await Promise.all(
      batch.map(async (file) => {
        const contentB64 = fs.readFileSync(file.absPath).toString('base64');
        const blobRes = await ghFetch<{ sha?: string; message?: string }>(
          `https://api.github.com/repos/${owner}/${repoName}/git/blobs`,
          token,
          {
            method: 'POST',
            body: JSON.stringify({
              content: contentB64,
              encoding: 'base64',
            }),
          }
        );
        if (blobRes.status >= 400 || !blobRes.data.sha) {
          throw new Error(
            blobRes.data.message || `Failed to upload ${file.relPath} to GitHub.`
          );
        }
        const isExec = (file.mode & 0o111) !== 0 || file.relPath.endsWith('gradlew');
        return {
          path: file.relPath.replace(/\\/g, '/'),
          mode: (isExec ? '100755' : '100644') as '100644' | '100755',
          type: 'blob' as const,
          sha: blobRes.data.sha,
        };
      })
    );
    treeItems.push(...uploaded);
  }

  // 6. Create full Git tree and commit
  const treeRes = await ghFetch<{ sha?: string; message?: string }>(
    `https://api.github.com/repos/${owner}/${repoName}/git/trees`,
    token,
    {
      method: 'POST',
      body: JSON.stringify({
        tree: treeItems,
      }),
    }
  );
  if (treeRes.status >= 400 || !treeRes.data.sha) {
    const msg = treeRes.data.message || '';
    if (msg.toLowerCase().includes('workflow')) {
      throw new Error(
        'Your GitHub token needs the "workflow" permission checked so it can upload the Android APK builder.'
      );
    }
    throw new Error(msg || 'Failed to create GitHub file tree.');
  }

  const commitRes = await ghFetch<{ sha?: string; message?: string }>(
    `https://api.github.com/repos/${owner}/${repoName}/git/commits`,
    token,
    {
      method: 'POST',
      body: JSON.stringify({
        message: 'Deploy CZ Chat with Native Google Sign-In & Fast Boot APK',
        tree: treeRes.data.sha,
        parents: [baseCommitSha],
      }),
    }
  );
  if (commitRes.status >= 400 || !commitRes.data.sha) {
    throw new Error(commitRes.data.message || 'Failed to create GitHub commit.');
  }

  const updateRefRes = await ghFetch<{ message?: string }>(
    `https://api.github.com/repos/${owner}/${repoName}/git/refs/heads/${defaultBranch}`,
    token,
    {
      method: 'PATCH',
      body: JSON.stringify({
        sha: commitRes.data.sha,
        force: true,
      }),
    }
  );
  if (updateRefRes.status >= 400) {
    const msg = updateRefRes.data.message || '';
    if (msg.toLowerCase().includes('workflow')) {
      throw new Error(
        'Your GitHub token is missing the "workflow" checkbox. Please generate a token with BOTH "repo" and "workflow" checked.'
      );
    }
    throw new Error(msg || 'Failed to push files to GitHub branch.');
  }

  // 7. Push to main/master automatically triggers build-android.yml; dispatch only for other default branches
  let workflowDispatched = defaultBranch === 'main' || defaultBranch === 'master';
  if (!workflowDispatched) {
    try {
      const dispatchRes = await ghFetch<{ message?: string }>(
        `https://api.github.com/repos/${owner}/${repoName}/actions/workflows/build-android.yml/dispatches`,
        token,
        {
          method: 'POST',
          body: JSON.stringify({
            ref: defaultBranch,
            inputs: {
              version_name: '1.0.0',
              version_code: '1',
            },
          }),
        }
      );
      workflowDispatched = dispatchRes.status === 204;
    } catch {
      workflowDispatched = false;
    }
  }

  return {
    owner,
    repo: repoName,
    branch: defaultBranch,
    repoUrl: `https://github.com/${owner}/${repoName}`,
    actionsUrl: `https://github.com/${owner}/${repoName}/actions`,
    filesUploaded: treeItems.length,
    workflowDispatched,
    sha1: signingSync.sha1,
    sha256: signingSync.sha256,
    signingSynced: signingSync.synced,
  };
}
