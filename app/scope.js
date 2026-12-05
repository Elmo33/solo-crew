// Per-project resource scope for integrations. The gate calls checkScope()
// for every integration tool call; a non-null return is the reason to deny.
// Prompts only *describe* the scope; this is what actually stops the call.
//
// scope shapes (config.projects[id].scope[integrationId]):
//   github: { repos: ['Owner/repo', …], confirmed }
//   neon:   { projectId: 'lucky-wildflower-123' }
//   vercel: { projectId: 'prj_…' }            (also used for the built-in Vercel tools)
//   resend / metricool / mcp: none in v1 (UI shows a warning)

const lc = s => String(s || '').toLowerCase();

// GitHub tools that never touch repository contents.
const GITHUB_ACCOUNT_TOOLS = new Set(['get_me', 'get_teams', 'search_users']);

function githubScope(name, input, scope) {
  const repos = (scope?.repos || []).map(lc);
  if (!repos.length) return 'no GitHub repos are set for this project (Projects → integrations → scope)';
  const owners = new Set(repos.map(r => r.split('/')[0]));
  if (GITHUB_ACCOUNT_TOOLS.has(name)) return null;

  const owner = input.owner ?? input.org;
  const repo = input.repo;
  if (owner && repo) {
    return repos.includes(lc(`${owner}/${repo}`)) ? null : `${owner}/${repo} is not one of this project's repos (${scope.repos.join(', ')})`;
  }

  if (typeof input.query === 'string' && /^search_/.test(name)) {
    if (name === 'search_repositories') {
      // Repository metadata: only within the project's owners.
      const q = qualifiers(input.query);
      const ok = q.user.concat(q.org).some(o => owners.has(lc(o))) || q.repo.some(r => repos.includes(lc(r)));
      return ok && q.user.concat(q.org).every(o => owners.has(lc(o))) && q.repo.every(r => repos.includes(lc(r)))
        ? null : 'search_repositories must be limited with user:/org:/repo: to this project\'s repos';
    }
    const q = qualifiers(input.query);
    if (!q.repo.length) return `${name} needs a repo: qualifier for one of this project's repos (${scope.repos.join(', ')})`;
    if (q.org.length || q.user.length) return `${name} may not use org: or user: qualifiers; use repo:`;
    const bad = q.repo.find(r => !repos.includes(lc(r)));
    return bad ? `${bad} is not one of this project's repos` : null;
  }

  // Owner-level calls (issue types, teams of an org): only for the project's owners.
  if (owner && !repo) return owners.has(lc(owner)) ? null : `${owner} is not an owner of this project's repos`;
  return `${name} is not limited to this project's repos`;
}

function qualifiers(query) {
  const out = { repo: [], org: [], user: [] };
  for (const m of String(query).matchAll(/(?:^|[\s(])-?(repo|org|user|owner):("?)([^\s")]+)\2/gi)) {
    const k = lc(m[1]) === 'owner' ? 'user' : lc(m[1]);
    out[k].push(m[3]);
  }
  return out;
}

// Neon tools that are about docs or Neon itself, not your data.
const NEON_GLOBAL_TOOLS = new Set(['search_docs', 'get_doc', 'list_incidents', 'list_regions', 'send_feedback', 'search_api']);

function neonScope(name, input, scope) {
  if (NEON_GLOBAL_TOOLS.has(name)) return null;
  if (!scope?.projectId) return 'no Neon project is set for this project (Projects → integrations → scope)';
  if (input.project_id == null) return `${name} must pass project_id ${scope.projectId}`;
  if (Array.isArray(input.project_ids)) {
    const bad = input.project_ids.find(p => p !== scope.projectId);
    if (bad) return `Neon project ${bad} is not this project's database`;
  }
  return input.project_id === scope.projectId ? null : `Neon project ${input.project_id} is not this project's database (${scope.projectId})`;
}

function vercelScope(name, input, scope) {
  if (!scope?.projectId) return 'no Vercel project is set for this project (Projects → integrations → scope)';
  const pid = input.projectId ?? input.project_id;
  if (pid != null) return pid === scope.projectId ? null : `Vercel project ${pid} is not this project's (${scope.projectId})`;
  // list_projects, get_deployment, get_build_logs: allowed here, but the
  // tool implementation must filter/verify results with vercelInScope().
  if (['list_projects', 'get_deployment', 'get_build_logs'].includes(name)) return null;
  if (name === 'list_deployments') return 'list_deployments must pass this project\'s projectId';
  return `${name} is not limited to this project's Vercel project`;
}

// For vercel-tools.js: drop/refuse results that belong to another project.
function vercelInScope(obj, scope) {
  if (!scope?.projectId) return false;
  const pid = obj?.projectId ?? obj?.project?.id ?? obj?.id;
  return pid === scope.projectId;
}

/**
 * @param it    ctx.integrations[server] = { type, scope, readonly, label }
 * @param name  tool name without the mcp__<server>__ prefix
 * @returns null (in scope) or a deny reason
 */
function checkScope(it, name, input = {}) {
  switch (it?.type) {
    case 'github': return githubScope(name, input, it.scope);
    case 'neon': return neonScope(name, input, it.scope);
    case 'vercel': return vercelScope(name, input, it.scope);
    default: return null; // resend, metricool, custom MCP: no resource scope in v1
  }
}

const UNSCOPED_TYPES = new Set(['resend', 'metricool', 'mcp']);

module.exports = { checkScope, vercelInScope, qualifiers, UNSCOPED_TYPES };
