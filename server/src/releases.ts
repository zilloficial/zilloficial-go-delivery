import { ApiError } from './errors';

const root = 'https://api.github.com/repos/zilloficial/zilloficial-go-delivery';

class GithubError extends ApiError {
  constructor(public githubStatus: number, message: string) {
    super(502, 'release_failed', message);
  }
}

async function github<T>(path: string, sha?: string): Promise<T> {
  const token = process.env.GO_RELEASE_TOKEN;
  if (!token) throw new ApiError(503, 'integration_not_configured', 'Configure GO_RELEASE_TOKEN no servidor.');
  let res: Response;
  try {
    res = await fetch(root + path, {
      headers: {
        Authorization: 'Bearer ' + token,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'go-delivery-server',
        'Content-Type': 'application/json',
      },
      // Curto de propósito: se o GitHub demorar, respondemos um erro
      // amigável antes de o proxy derrubar a conexão (era o "Failed to
      // fetch" cru na tela do painel).
      signal: AbortSignal.timeout(8000),
      ...(sha ? { method: 'PATCH', body: JSON.stringify({ sha, force: false }) } : {}),
    });
  } catch {
    throw new GithubError(0, 'Não foi possível falar com o GitHub agora. Tente de novo em instantes.');
  }
  if (!res.ok) {
    // Drena o corpo para liberar a conexão; nunca expõe detalhe do GitHub.
    await res.text().catch(() => undefined);
    throw new GithubError(res.status,
      'Não foi possível consultar as alterações no GitHub. Confira as branches main e production e as permissões do token.');
  }
  try {
    return await res.json() as T;
  } catch {
    throw new GithubError(res.status, 'O GitHub respondeu de forma inesperada. Tente de novo em instantes.');
  }
}

type Comparison = {
  status: string; total_commits: number;
  commits: { sha: string; commit: { message: string } }[];
};

export async function releases() {
  const tip = async (name: string) => (await github<{ object: { sha: string } }>('/git/ref/heads/' + name)).object.sha;
  const head = await tip('main');
  let base: string;
  try {
    base = await tip('production');
  } catch (e) {
    // Sem branch production ainda não há base aprovada separada: o código
    // implantado é a própria main, então não há alterações pendentes aqui
    // (a publicação aos usuários é o botão Atualizar, via banco).
    if (e instanceof GithubError && e.githubStatus === 404) {
      return { base: head, head, ready: true, total: 0,
        url: root.replace('api.github.com/repos', 'github.com') + '/commits/main',
        changes: [] as { sha: string; message: string }[] };
    }
    throw e;
  }
  if (base === head) {
    return { base, head, ready: true, total: 0,
      url: root.replace('api.github.com/repos', 'github.com') + '/commits/main',
      changes: [] as { sha: string; message: string }[] };
  }
  const diff = '/compare/' + base + '...' + head;
  // per_page limita o payload quando as branches divergem muito.
  const data = await github<Comparison>(diff + '?per_page=100');
  return { base, head, ready: data.status === 'ahead', total: data.total_commits,
    url: root.replace('api.github.com/repos', 'github.com') + diff,
    changes: data.commits.slice(0, 100).map(c => ({ sha: c.sha, message: c.commit.message })) };
}

export async function publish(base: string, head: string) {
  const current = await releases();
  if (!current.ready || current.base !== base || current.head !== head)
    throw new ApiError(409, 'release_changed', 'A versão mudou. Consulte e revise novamente.');
  await github('/git/refs/heads/production', head);
  return { approved: head };
}
