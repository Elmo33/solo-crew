// Read-only Vercel tools over the REST API (Vercel's hosted MCP server only
// accepts allow-listed OAuth clients). The token never reaches the model.
// Project scoping: when `scope` is given, results are limited to scope.projectId.
// The gate can't see the project behind a bare deployment id, so the checks
// for get_deployment / get_build_logs / list_projects live here.
const { vercelInScope } = require('./scope');

const API = 'https://api.vercel.com';
const MAX = 20000;

async function vget(token, teamId, pathname, params = {}) {
  const url = new URL(API + pathname);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
  if (teamId) url.searchParams.set('teamId', teamId);
  const res = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
  const text = await res.text();
  if (!res.ok) {
    let msg = text.slice(0, 300);
    try { msg = JSON.parse(text).error?.message || msg; } catch { /* keep raw */ }
    throw new Error(`Vercel API ${res.status}: ${msg}`);
  }
  return JSON.parse(text);
}

const clip = v => { const s = typeof v === 'string' ? v : JSON.stringify(v, null, 1); return s.length > MAX ? s.slice(0, MAX) + '\n…(truncated)' : s; };
const ok = v => ({ content: [{ type: 'text', text: clip(v) }] });
const OUT_OF_SCOPE = 'That deployment belongs to a Vercel project outside this project. Use list_deployments for this project\'s deployments.';

// `scope` undefined = old behaviour (no project scoping). `scope` given = enforce it.
function vercelTools({ tool, z, token, teamId, scope }) {
  const scoped = scope !== undefined;
  const run = fn => async args => { try { return ok(await fn(args)); } catch (e) { return { content: [{ type: 'text', text: `Error: ${e.message}` }], isError: true }; } };

  async function ownDeployment(idOrUrl) {
    const x = await vget(token, teamId, `/v13/deployments/${encodeURIComponent(idOrUrl)}`);
    if (scoped && !vercelInScope({ projectId: x.projectId }, scope)) throw new Error(OUT_OF_SCOPE);
    return x;
  }

  return [
    tool('list_projects', 'List Vercel projects (name, id, framework, latest deployments).', { search: z.string().optional() }, run(async ({ search }) => {
      const d = await vget(token, teamId, '/v9/projects', { limit: 50, search });
      return (d.projects || [])
        .filter(p => !scoped || vercelInScope({ projectId: p.id }, scope))
        .map(p => ({ id: p.id, name: p.name, framework: p.framework, updatedAt: new Date(p.updatedAt).toISOString(), productionUrl: p.targets?.production?.alias?.[0] }));
    })),
    tool('list_deployments', 'List recent deployments, optionally for one project and/or state (READY, ERROR, BUILDING, CANCELED).', {
      projectId: z.string().optional(), state: z.string().optional(), target: z.enum(['production', 'preview']).optional(), limit: z.number().int().min(1).max(50).optional(),
    }, run(async ({ projectId, state, target, limit }) => {
      if (scoped) {
        if (!scope?.projectId) throw new Error('No Vercel project is set for this project.');
        if (projectId && projectId !== scope.projectId) throw new Error(`Vercel project ${projectId} is not this project's.`);
        projectId = scope.projectId;
      }
      const d = await vget(token, teamId, '/v6/deployments', { projectId, state, target, limit: limit || 10 });
      return (d.deployments || []).map(x => ({ id: x.uid, url: x.url, name: x.name, state: x.state || x.readyState, target: x.target, createdAt: new Date(x.created || x.createdAt).toISOString(), commit: x.meta?.githubCommitMessage, branch: x.meta?.githubCommitRef }));
    })),
    tool('get_deployment', 'Get details of one deployment by id or URL.', { idOrUrl: z.string() }, run(async ({ idOrUrl }) => {
      const x = await ownDeployment(idOrUrl);
      return { id: x.id, url: x.url, state: x.readyState, target: x.target, createdAt: x.createdAt && new Date(x.createdAt).toISOString(), errorMessage: x.errorMessage, errorCode: x.errorCode, aliases: x.alias, regions: x.regions, commit: x.gitSource || x.meta };
    })),
    tool('get_build_logs', 'Get the build log of a deployment (useful when a deploy failed).', { id: z.string(), limit: z.number().int().min(10).max(2000).optional() }, run(async ({ id, limit }) => {
      if (scoped) await ownDeployment(id);
      const d = await vget(token, teamId, `/v3/deployments/${encodeURIComponent(id)}/events`, { limit: limit || 400, builds: 1 });
      const events = Array.isArray(d) ? d : d.events || [];
      return events.map(e => e.text || e.payload?.text).filter(Boolean).join('\n') || '(no build output)';
    })),
  ];
}

async function testVercel(token, teamId) {
  const u = await vget(token, teamId, '/v2/user');
  return `Connected as ${u.user?.username || u.user?.email || 'unknown'}`;
}

module.exports = { vercelTools, testVercel };
