import { ApiError } from './errors';

const root = 'https://api.github.com/repos/zilloficial/zilloficial-go-delivery';
async function github<T>(path: string, sha?: string): Promise<T> {
  const token = process.env.GO_RELEASE_TOKEN;
  if (!token) throw new ApiError(503, 'integration_not_configured', 'Configure GO_RELEASE_TOKEN no servidor.');
  const res = await fetch(root + path, {
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(10000),
    ...(sha ? { method: 'PATCH', body: JSON.stringify({ sha, force: false }) } : {}),
  });
  if (!res.ok) throw new ApiError(502, 'release_failed', 'Confira as branches main e production e as permissões do token. Consulte o estado antes de tentar novamente.');
  return await res.json() as T;
}

type Comparison = {
  status: string; total_commits: number;
  commits: { sha: string; commit: { message: string } }[];
};

export async function releases() {
  const tip = async (name: string) => (await github<{ object: { sha: string } }>('/git/ref/heads/' + name)).object.sha;
  const [base, head] = await Promise.all([tip('production'), tip('main')]);
  const diff = '/compare/' + base + '...' + head;
  const data = await github<Comparison>(diff);
  return { base, head, ready: data.status === 'ahead', total: data.total_commits,
    url: root.replace('api.github.com/repos', 'github.com') + diff,
    changes: data.commits.map(c => ({ sha: c.sha, message: c.commit.message })) };
}

export async function publish(base: string, head: string) {
  const current = await releases();
  if (!current.ready || current.base !== base || current.head !== head)
    throw new ApiError(409, 'release_changed', 'A versão mudou. Consulte e revise novamente.');
  await github('/git/refs/heads/production', head);
  return { approved: head };
}
