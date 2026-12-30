import { risSnapshot } from './server/risSnapshot.ts';
import { routeFor } from './server/routesBGP.ts';
import { config } from 'dotenv';
import express, { type RequestHandler } from 'express';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSessionToken, createStepToken, hashSessionId, readSession, readStepToken, setSessionCookie, setStepCookie, type StepKind } from './auth.ts';
import { createMfa } from './server/mfa/service.ts';
import { aiConfigured, aiSettings, createAi, type AiEvent } from './server/ai.ts';
import { fetchLogoFromSite, LogoError } from './server/logo.ts';
import { agentRouter, headTags, HEAD_MARK, notFound, STATIC_HOME_MARK, staticHome } from './server/agentDocs.ts';
import { createCti, ctiConfigured } from './server/cti.ts';
import { rateLimit } from './server/rateLimit.ts';
import { classifyIndicator, normalizeIndicator } from './src/utils/validator.ts';
import { openDatabase } from './server/db.ts';
import { createJobs } from './server/jobs.ts';
import { recipients, sendMail, smtpConfigured } from './server/mailer.ts';
import { seedDemoData } from './server/seed.ts';
import { createStore, PUBLIC_OPS, StoreError, type Actor } from './server/store.ts';
import { createLoginAlerts } from './server/loginAlerts.ts';
import { canOpenVault, createUsers, SESSION_IDLE_MS, toActor, toPublic, type UserRow } from './server/users.ts';

const app = express();
config({ path: ['.env.local', '.env'], quiet: true });
const port = Number(process.env.PORT || 3000);
const production = process.argv.includes('--production');
const host = process.env.HOST || (production ? '0.0.0.0' : '127.0.0.1');
const rootDir = path.dirname(fileURLToPath(import.meta.url));

// Render (e outros PaaS) ficam atrás de um proxy; sem isso req.ip seria sempre o IP do proxy.
app.set('trust proxy', Number(process.env.TRUST_PROXY_HOPS || 1));
app.disable('x-powered-by');

// Origem pública do app (links e logo nos e-mails e no QR do MFA).
const configuredOrigin = (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, '');

// Base compartilhada da equipe.
const db = await openDatabase(rootDir);
const store = createStore(db);
const users = createUsers(db);
const loginAlerts = createLoginAlerts(db);
// O ícone só vai no QR com endereço https: o aplicativo do celular busca a imagem pela internet.
const mfa = createMfa(db, { iconUrl: /^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(configuredOrigin) ? `${configuredOrigin}/brand/guardlist-icon.png` : undefined });
const cti = createCti(db);
const startedAt = Date.now();

if (db.kind === 'pglite') {
  if (production) console.warn('Aviso: DATABASE_URL não definido; usando banco local temporário. Configure o Neon no Render.');
  if (await store.isEmpty()) await seedDemoData(db);
}
const bootstrapped = await users.bootstrapFromEnv();
if (bootstrapped > 0) console.log(`Usuários iniciais criados: ${bootstrapped}.`);
const newMaster = await users.ensureMaster();
if (newMaster) console.log(`Usuário master definido: ${newMaster}.`);
if ((await users.count()) === 0) {
  console.warn('Aviso: nenhum usuário cadastrado. Defina APP_USERS ou ADMIN_INITIAL_PASSWORD para criar o primeiro administrador.');
}

const sessionSecret = process.env.SESSION_SECRET || randomBytes(32).toString('hex');
if (!process.env.SESSION_SECRET) {
  console.warn('Aviso: SESSION_SECRET não definido; as sessões expiram a cada reinício do servidor.');
}

// Cabeçalhos de segurança: o app não pode ser aberto dentro de outro site e só carrega recursos do próprio domínio.
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  if (production) {
    res.setHeader(
      'Content-Security-Policy',
      [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob:",
        "font-src 'self' data:",
        "media-src 'self'",
        "connect-src 'self'",
        "frame-src 'self'",
        "frame-ancestors 'none'",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'"
      ].join('; ')
    );
    if (req.secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
});

// Health check usado pelo Render; fica fora da autenticação.
app.get('/healthz', (_req, res) => res.json({ ok: true }));

const abuseSummaryLimit = rateLimit('AbuseIPDB', Number(process.env.ABUSE_SUMMARY_RATE_LIMIT_PER_MIN || 120));
const loginLimit = rateLimit('login', 20, 15 * 60_000);
const passwordLimit = rateLimit('senha', 10, 15 * 60_000);

// Sessão válida = cookie assinado + sessão aberta no banco + usuário ativo na mesma versão de sessão.
async function currentUser(req: express.Request): Promise<(UserRow & { session_id: string }) | null> {
  const session = readSession(sessionSecret, req);
  if (!session) return null;
  return users.bySession(session.sid);
}

async function startSession(req: express.Request, res: express.Response, row: UserRow) {
  const ip = req.ip || null;
  const userAgent = req.get('user-agent') || null;
  const sid = await users.createSession(row, ip, userAgent);
  setSessionCookie(req, res, createSessionToken(sessionSecret, sid));
  // O aviso de acesso novo nunca impede o login.
  await loginAlerts.record(row.id, hashSessionId(sid), ip, userAgent).catch((error: unknown) => console.error(error));
}

function sendError(res: express.Response, error: unknown) {
  if (error instanceof StoreError) return res.status(error.status).json({ error: error.message });
  console.error(error);
  return res.status(500).json({ error: 'Erro interno. Tente novamente.' });
}

const jsonSmall = express.json({ limit: '8kb' });

app.get('/api/auth/me', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const row = await currentUser(req).catch(() => null);
  return res.json({ authEnabled: true, user: row ? toPublic(row) : null, idleTimeoutMs: SESSION_IDLE_MS });
});

app.post('/api/auth/login', loginLimit, jsonSmall, async (req, res) => {
  const username = typeof req.body?.username === 'string' ? req.body.username : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!username || !password || username.length > 64 || password.length > 256) {
    return res.status(400).json({ error: 'Informe usuário e senha.' });
  }
  try {
    const result = await users.authenticate(username, password);
    if (result && 'lockedUntil' in result) {
      const minutes = Math.max(1, Math.ceil((new Date(result.lockedUntil).getTime() - Date.now()) / 60_000));
      return res.status(423).json({ error: `Conta bloqueada por excesso de tentativas. Tente de novo em ${minutes} min ou peça a um administrador para liberar.` });
    }
    if (!result) return res.status(401).json({ error: 'Usuário ou senha incorretos.' });
    // Com a verificação em duas etapas exigida, a sessão só abre depois do código (ou do cadastro dele).
    if (await mfa.isRequired()) {
      if (!mfa.available()) {
        return res.status(503).json({ error: 'A verificação em duas etapas está exigida, mas falta MFA_SECRET_KEY no servidor. Defina a chave no Render.' });
      }
      const kind: StepKind = result.row.mfa_enabled_at ? 'mfa' : 'mfa-setup';
      setStepCookie(req, res, createStepToken(sessionSecret, { uid: result.row.id, ver: result.row.session_version, kind }));
      return res.json({ step: kind });
    }
    await startSession(req, res, result.row);
    return res.json({ user: toPublic(result.row) });
  } catch (error) {
    return sendError(res, error);
  }
});

// Sair invalida a sessão no servidor: um cookie copiado antes deixa de valer.
app.post('/api/auth/logout', async (req, res) => {
  const row = await currentUser(req).catch(() => null);
  if (row) await users.revokeSessionById(row.session_id).catch((error: unknown) => console.error(error));
  setSessionCookie(req, res, null);
  return res.json({ ok: true });
});

// Usuário da etapa pendente do login, se o cookie for válido, do tipo esperado e da versão de sessão atual.
async function stepUser(req: express.Request, kind: StepKind): Promise<UserRow | null> {
  const step = readStepToken(sessionSecret, req);
  if (!step || step.kind !== kind) return null;
  const row = await users.byId(step.uid);
  return row && row.active && row.session_version === step.ver ? row : null;
}

const STEP_EXPIRED = 'A verificação expirou. Entre com usuário e senha de novo.';

app.post('/api/auth/mfa', passwordLimit, jsonSmall, async (req, res) => {
  try {
    const row = await stepUser(req, 'mfa');
    if (!row) return res.status(401).json({ error: STEP_EXPIRED, code: 'MFA_STEP_EXPIRED' });
    const code = typeof req.body?.code === 'string' ? req.body.code.slice(0, 20) : undefined;
    const recoveryCode = typeof req.body?.recoveryCode === 'string' ? req.body.recoveryCode.slice(0, 40) : undefined;
    const result = await mfa.verify(row.id, { code, recoveryCode });
    if (typeof result === 'object') {
      setStepCookie(req, res, null);
      const minutes = Math.max(1, Math.ceil((new Date(result.lockedUntil).getTime() - Date.now()) / 60_000));
      return res.status(423).json({ error: `Conta bloqueada por excesso de tentativas. Tente de novo em ${minutes} min ou peça a um administrador para liberar.` });
    }
    if (result === 'bad') return res.status(401).json({ error: 'Código incorreto.' });
    setStepCookie(req, res, null);
    await startSession(req, res, row);
    return res.json({ user: toPublic(row) });
  } catch (error) {
    return sendError(res, error);
  }
});

// Cadastro do autenticador: na etapa pendente do login (exigência ligada, sem cadastro) ou já logado (Minha conta).
async function setupUser(req: express.Request): Promise<{ row: UserRow; pending: boolean } | null> {
  const pending = await stepUser(req, 'mfa-setup');
  if (pending) return { row: pending, pending: true };
  const logged = await currentUser(req).catch(() => null);
  return logged && !logged.must_change_password ? { row: logged, pending: false } : null;
}

app.get('/api/auth/mfa/setup', async (req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    const who = await setupUser(req);
    if (!who) return res.status(401).json({ error: STEP_EXPIRED, code: 'MFA_STEP_EXPIRED' });
    return res.json(await mfa.startSetup(who.row.id, who.row.username));
  } catch (error) {
    return sendError(res, error);
  }
});

app.post('/api/auth/mfa/enable', passwordLimit, jsonSmall, async (req, res) => {
  try {
    const who = await setupUser(req);
    if (!who) return res.status(401).json({ error: STEP_EXPIRED, code: 'MFA_STEP_EXPIRED' });
    const recoveryCodes = await mfa.confirmSetup(who.row.id, String(req.body?.code ?? '').slice(0, 20));
    if (!recoveryCodes) return res.status(401).json({ error: 'Código incorreto.' });
    const row = (await users.byId(who.row.id))!;
    if (who.pending) {
      setStepCookie(req, res, null);
      await startSession(req, res, row);
    }
    return res.json({ recoveryCodes, user: toPublic(row) });
  } catch (error) {
    return sendError(res, error);
  }
});

app.post('/api/auth/change-password', passwordLimit, jsonSmall, async (req, res) => {
  const row = await currentUser(req).catch(() => null);
  if (!row) return res.status(401).json({ error: 'Sessão expirada. Entre novamente.' });
  try {
    const updated = await users.changeOwnPassword(row.id, req.body?.currentPassword, req.body?.newPassword);
    await startSession(req, res, updated);
    return res.json({ user: toPublic(updated) });
  } catch (error) {
    return sendError(res, error);
  }
});

// Demais rotas de API exigem sessão válida e senha definitiva.
app.use('/api', async (req, res, next) => {
  const row = await currentUser(req).catch(() => null);
  if (!row) return res.status(401).json({ error: 'Sessão expirada. Entre novamente.' });
  if (row.must_change_password) return res.status(403).json({ error: 'Troque sua senha para continuar.', code: 'PASSWORD_CHANGE_REQUIRED' });
  res.locals.actor = toActor(row) satisfies Actor;
  res.locals.userId = row.id;
  res.locals.sessionId = row.session_id;
  return next();
});

// Sessões abertas: cada pessoa vê e encerra as suas; administradores, as de qualquer usuário.
app.get('/api/sessions', async (_req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ sessions: await users.listSessions(res.locals.userId, res.locals.sessionId) });
  } catch (error) {
    return sendError(res, error);
  }
});

// Atividade da pessoa no navegador (mouse, teclado, toque): renova o prazo de inatividade da sessão.
app.post('/api/activity', async (_req, res) => {
  try {
    await users.touchSession(res.locals.sessionId);
    return res.json({ ok: true });
  } catch (error) {
    return sendError(res, error);
  }
});

// Avisos de acesso novo à conta, mostrados nas outras sessões da pessoa.
app.get('/api/alerts', async (_req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ alerts: await loginAlerts.listFor(res.locals.userId, res.locals.sessionId) });
  } catch (error) {
    return sendError(res, error);
  }
});

app.post('/api/alerts/:id/dismiss', async (req, res) => {
  try {
    await loginAlerts.dismiss(res.locals.userId, Number(req.params.id));
    return res.json({ ok: true });
  } catch (error) {
    return sendError(res, error);
  }
});

app.post('/api/sessions/revoke-others', async (_req, res) => {
  try {
    await users.revokeOtherSessions(res.locals.userId, res.locals.sessionId, (res.locals.actor as Actor).username);
    return res.json({ ok: true });
  } catch (error) {
    return sendError(res, error);
  }
});

app.delete('/api/sessions/:id', async (req, res) => {
  try {
    await users.revokeSession(res.locals.actor as Actor, res.locals.userId, req.params.id);
    return res.json({ ok: true });
  } catch (error) {
    return sendError(res, error);
  }
});

// Dados da equipe: cada operação do app vira POST /api/data/<operação> com { args: [...] }.
const publicOps = new Set<string>(PUBLIC_OPS);
app.post('/api/data/:op', express.json({ limit: '30mb' }), async (req, res) => {
  const op = req.params.op;
  if (!publicOps.has(op)) return res.status(404).json({ error: 'Operação desconhecida.' });
  const args = Array.isArray(req.body?.args) ? req.body.args : [];
  try {
    const fn = store[op as keyof typeof store] as (actor: Actor, ...rest: unknown[]) => Promise<unknown>;
    const result = await fn(res.locals.actor as Actor, ...args);
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ result: result ?? null });
  } catch (error) {
    return sendError(res, error);
  }
});

// Gestão de usuários (somente administradores).
const adminOnly: RequestHandler = (_req, res, next) =>
  (res.locals.actor as Actor).role === 'admin' ? next() : res.status(403).json({ error: 'Apenas administradores podem fazer isso.' });

app.get('/api/users', adminOnly, async (_req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ users: await users.list() });
  } catch (error) {
    return sendError(res, error);
  }
});

app.post('/api/users', adminOnly, jsonSmall, async (req, res) => {
  try {
    return res.status(201).json({ user: await users.create(res.locals.actor as Actor, req.body ?? {}) });
  } catch (error) {
    return sendError(res, error);
  }
});

app.patch('/api/users/:id', adminOnly, jsonSmall, async (req, res) => {
  try {
    return res.json({ user: await users.update(res.locals.actor as Actor, Number(req.params.id), req.body ?? {}) });
  } catch (error) {
    return sendError(res, error);
  }
});

app.delete('/api/users/:id', adminOnly, async (req, res) => {
  try {
    await users.remove(res.locals.actor as Actor, Number(req.params.id));
    return res.json({ ok: true });
  } catch (error) {
    return sendError(res, error);
  }
});

app.get('/api/users/:id/sessions', adminOnly, async (req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ sessions: await users.listSessions(Number(req.params.id), res.locals.sessionId) });
  } catch (error) {
    return sendError(res, error);
  }
});

app.post('/api/users/:id/sessions/revoke-all', adminOnly, async (req, res) => {
  try {
    await users.revokeAllSessions(res.locals.actor as Actor, Number(req.params.id));
    return res.json({ ok: true });
  } catch (error) {
    return sendError(res, error);
  }
});

// Verificação em duas etapas da própria conta (Minha conta).
app.get('/api/mfa/status', async (_req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    const row = (await users.byId(res.locals.userId))!;
    return res.json({
      available: mfa.available(),
      required: await mfa.isRequired(),
      enrolled: Boolean(row.mfa_enabled_at),
      enrolledAt: row.mfa_enabled_at ? new Date(row.mfa_enabled_at).toISOString() : null,
      recoveryLeft: row.mfa_recovery?.length ?? 0
    });
  } catch (error) {
    return sendError(res, error);
  }
});

app.post('/api/mfa/recovery', passwordLimit, jsonSmall, async (req, res) => {
  try {
    const codes = await mfa.regenerateRecovery(res.locals.userId, String(req.body?.code ?? '').slice(0, 20));
    if (!codes) return res.status(401).json({ error: 'Código incorreto.' });
    return res.json({ recoveryCodes: codes });
  } catch (error) {
    return sendError(res, error);
  }
});

app.post('/api/mfa/disable', passwordLimit, jsonSmall, async (req, res) => {
  try {
    const ok = await mfa.disable(res.locals.userId, String(req.body?.code ?? '').slice(0, 20));
    if (!ok) return res.status(401).json({ error: 'Código incorreto.' });
    return res.json({ ok: true });
  } catch (error) {
    return sendError(res, error);
  }
});

// Exigência para a equipe (Administração).
app.get('/api/mfa/policy', adminOnly, async (_req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    const me = (await users.byId(res.locals.userId))!;
    return res.json({ available: mfa.available(), required: await mfa.isRequired(), selfEnrolled: Boolean(me.mfa_enabled_at), ...(await mfa.stats()) });
  } catch (error) {
    return sendError(res, error);
  }
});

app.post('/api/mfa/policy', adminOnly, jsonSmall, async (req, res) => {
  try {
    await mfa.setRequired(res.locals.actor as Actor, res.locals.userId, req.body?.required === true);
    return res.json({ required: await mfa.isRequired() });
  } catch (error) {
    return sendError(res, error);
  }
});

app.post('/api/users/:id/mfa/reset', adminOnly, async (req, res) => {
  try {
    await users.assertCanResetMfa(res.locals.actor as Actor, Number(req.params.id));
    await mfa.reset(res.locals.actor as Actor, Number(req.params.id));
    return res.json({ ok: true });
  } catch (error) {
    return sendError(res, error);
  }
});

// Transferir o master: só o master atual (conferido em users.transferMaster).
app.post('/api/users/:id/master', adminOnly, async (req, res) => {
  try {
    return res.json({ user: await users.transferMaster(res.locals.actor as Actor, Number(req.params.id)) });
  } catch (error) {
    return sendError(res, error);
  }
});

app.post('/api/users/:id/reset-password', adminOnly, passwordLimit, jsonSmall, async (req, res) => {
  try {
    await users.resetPassword(res.locals.actor as Actor, Number(req.params.id), req.body?.password, req.body?.mustChangePassword);
    return res.json({ ok: true });
  } catch (error) {
    return sendError(res, error);
  }
});

type AbuseListSummary = {
  indicator: string;
  fetchedAt: string;
  status: 'ok' | 'not_configured' | 'rate_limited' | 'error';
  data?: {
    domain: string | null;
    hostnames: string[];
    totalReports: number;
    lastReportedAt: string | null;
    abuseConfidenceScore: number;
  };
  message?: string;
};

// Resumo do AbuseIPDB de uma linha da lista do cliente. Usa o mesmo cache de 90 dias da importação
// (server/cti.ts), então o mesmo IP não gasta a cota de novo em outra tela.
app.get('/api/abuse-summary/:indicator', abuseSummaryLimit, async (req, res) => {
  const indicator = String(req.params.indicator || '').trim().toLowerCase();
  if (!isIP(indicator)) {
    return res.status(400).json({ error: 'O resumo AbuseIPDB aceita apenas endereços IPv4 ou IPv6 individuais.' });
  }
  try {
    const { results, configured } = await cti.enrich([indicator], { force: req.query.refresh === '1', limit: 1 });
    const summary = results[indicator];
    const abuseError = summary?.errors?.find((e) => e.startsWith('AbuseIPDB'));
    const value: AbuseListSummary = {
      indicator,
      fetchedAt: summary?.fetchedAt ?? new Date().toISOString(),
      status: !configured || !process.env.ABUSEIPDB_API_KEY ? 'not_configured' : abuseError ? (/limite/i.test(abuseError) ? 'rate_limited' : 'error') : summary && summary.score !== null ? 'ok' : 'error',
      message: !process.env.ABUSEIPDB_API_KEY ? 'Chave não configurada no servidor.' : abuseError,
      data: summary && summary.score !== null ? {
        domain: summary.domain,
        hostnames: (summary.hostnames ?? []).slice(0, 5),
        totalReports: summary.totalReports ?? 0,
        lastReportedAt: summary.lastReportedAt,
        abuseConfidenceScore: summary.score
      } : undefined
    };
    res.setHeader('Cache-Control', 'no-store');
    return res.json(value);
  } catch (error) {
    return sendError(res, error);
  }
});

app.get('/api/cti/ris/:family', rateLimit('tabelas RIS', 24), risSnapshot);
const routeLimit = rateLimit('blocos BGP', 40);
app.post('/api/cti/routes', routeLimit, jsonSmall, async (req, res) => {
  const ips: unknown = req.body?.ips;
  if (!Array.isArray(ips) || !ips.length || ips.length > 4 || ips.some(ip => typeof ip !== 'string' || ip.length > 45)) {
    return res.status(400).json({ error: 'Envie de 1 a 4 endereços por requisição.' });
  }
  res.setHeader('Cache-Control', 'no-store');
  return res.json(await Promise.all([...new Set<string>(ips)].map(ip => routeFor(ip))));
});

// Análise detalhada de um IP (página Análise de IP): uma consulta por vez, com as denúncias do AbuseIPDB.
const analyzeLimit = rateLimit('análise de IP', Number(process.env.CTI_ANALYZE_RATE_LIMIT_PER_MIN || 30));
app.post('/api/cti/analyze', analyzeLimit, jsonSmall, async (req, res) => {
  const ip = typeof req.body?.ip === 'string' ? req.body.ip.trim().toLowerCase() : '';
  if (isIP(ip) === 0) return res.status(400).json({ error: 'Informe um endereço IP válido.' });
  try {
    res.setHeader('Cache-Control', 'no-store');
    return res.json(await cti.analyze(ip, { force: req.body?.force === true }));
  } catch (error) {
    return sendError(res, error);
  }
});

// Análise de uma rede CIDR IPv4 (página Análise de IP): IPs denunciados dentro dela.
app.post('/api/cti/analyze-block', analyzeLimit, jsonSmall, async (req, res) => {
  const network = typeof req.body?.network === 'string' ? req.body.network.trim() : '';
  const [address, prefix, extra] = network.split('/');
  if (extra !== undefined || isIP(address) !== 4 || !/^\d{1,2}$/.test(prefix ?? '') || Number(prefix) > 32) {
    return res.status(400).json({ error: 'Informe uma rede IPv4 no formato 192.0.2.0/24.' });
  }
  try {
    res.setHeader('Cache-Control', 'no-store');
    return res.json(await cti.analyzeBlock(network, { force: req.body?.force === true }));
  } catch (error) {
    return sendError(res, error);
  }
});

// Reputação de vários IPs de uma vez (triagem da importação e gráficos). Até 100 consultas novas por chamada;
// o restante vem do cache ou fica para a próxima chamada.
const enrichLimit = rateLimit('reputação', Number(process.env.CTI_ENRICH_RATE_LIMIT_PER_MIN || 20));
app.post('/api/cti/enrich', enrichLimit, express.json({ limit: '512kb' }), async (req, res) => {
  const indicators = Array.isArray(req.body?.indicators) ? req.body.indicators.filter((x: unknown) => typeof x === 'string').slice(0, 5000) : [];
  try {
    res.setHeader('Cache-Control', 'no-store');
    return res.json(await cti.enrich(indicators, { force: req.body?.force === true }));
  } catch (error) {
    return sendError(res, error);
  }
});

// ---------- Assistente de IA (opcional: só com AI_BASE_URL e AI_MODEL) ----------
const ai = createAi({ db, store, cti });
const aiLimit = rateLimit('assistente de IA', Number(process.env.AI_RATE_LIMIT_PER_MIN || 12));

app.get('/api/ai/status', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  return res.json({ configured: aiConfigured(), model: aiConfigured() ? aiSettings().model : null });
});

function aiErrorMessage(error: unknown): string {
  const err = error as { name?: string; message?: string; cause?: { code?: string } };
  if (err?.name === 'TimeoutError') return 'A IA demorou demais para responder. Tente uma pergunta mais curta ou tente de novo.';
  if (err?.name === 'AbortError') return 'Resposta interrompida.';
  if (err?.cause?.code === 'ECONNREFUSED' || /fetch failed/i.test(err?.message ?? '')) {
    return `Não foi possível falar com o servidor de IA (${aiSettings().baseUrl}). Verifique se ele está ligado.`;
  }
  return err?.message || 'Falha no assistente de IA.';
}

// Resposta em partes (uma linha JSON por evento): o texto aparece enquanto a IA escreve.
function streamAi(res: express.Response, run: (emit: (e: AiEvent) => void, signal: AbortSignal) => Promise<void>) {
  if (!aiConfigured()) return res.status(404).json({ error: 'Assistente de IA não configurado neste servidor.' });
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
  const stop = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) stop.abort();
  });
  const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(aiSettings().timeoutMs)]);
  const emit = (event: AiEvent) => {
    if (!res.writableEnded) res.write(`${JSON.stringify(event)}\n`);
  };
  run(emit, signal)
    .catch((error) => {
      if (!stop.signal.aborted) emit({ type: 'error', error: aiErrorMessage(error) });
    })
    .finally(() => res.end());
}

app.post('/api/ai/chat', aiLimit, express.json({ limit: '256kb' }), (req, res) => {
  const raw: unknown[] = Array.isArray(req.body?.messages) ? req.body.messages : [];
  const messages = raw
    .filter((m): m is { role: 'user' | 'assistant'; content: string } => {
      const msg = m as { role?: unknown; content?: unknown };
      return (msg?.role === 'user' || msg?.role === 'assistant') && typeof msg.content === 'string' && msg.content.trim() !== '';
    })
    .map((m) => ({ role: m.role, content: m.content.slice(0, 4000) }));
  if (!messages.length || messages.at(-1)!.role !== 'user') return res.status(400).json({ error: 'Envie uma pergunta.' });
  return streamAi(res, (emit, signal) => ai.chat(res.locals.actor as Actor, messages, emit, signal));
});

app.post('/api/ai/indicator', aiLimit, jsonSmall, (req, res) => {
  const indicator = normalizeIndicator(String(req.body?.indicator ?? ''));
  if (!indicator || !classifyIndicator(indicator).isValid) return res.status(400).json({ error: 'Informe um IP, CIDR ou domínio válido.' });
  return streamAi(res, (emit, signal) => ai.analyzeIndicator(res.locals.actor as Actor, indicator, emit, signal));
});

app.post('/api/ai/case-reason', aiLimit, express.json({ limit: '256kb' }), (req, res) => {
  const pick = (value: unknown) => (Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string').slice(0, 2000) : []);
  const input = { ips: pick(req.body?.ips), cidrs: pick(req.body?.cidrs), domains: pick(req.body?.domains), note: typeof req.body?.note === 'string' ? req.body.note : undefined };
  if (!input.ips.length && !input.cidrs.length && !input.domains.length) return res.status(400).json({ error: 'Valide os indicadores antes de pedir o texto.' });
  return streamAi(res, (emit, signal) => ai.writeCaseReason(res.locals.actor as Actor, input, emit, signal));
});

// Logo do cliente a partir do site dele (o navegador reduz e grava com setClientLogo).
const logoLimit = rateLimit('busca de logo', 10);
app.post('/api/logo/fetch', logoLimit, jsonSmall, async (req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    return res.json(await fetchLogoFromSite(String(req.body?.site ?? '')));
  } catch (error) {
    return res.status(400).json({ error: error instanceof LogoError ? error.message : 'Não foi possível buscar a logo.' });
  }
});

const publicOrigin = () => (/^https?:\/\/[a-z0-9.-]+(:\d+)?$/i.test(configuredOrigin) ? configuredOrigin : `http://localhost:${port}`);
const jobs = createJobs(db, store, publicOrigin);
jobs.start();

// Status do sistema (somente administradores): banco, chaves, e-mail, rotinas, última importação e proxy.
app.get('/api/status', adminOnly, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const t0 = Date.now();
    await db.query('SELECT 1');
    const dbLatencyMs = Date.now() - t0;
    const [counts, lastImport, runs, pending, cacheCount] = await Promise.all([
      db.query<{ clients: number; entries: number; users: number }>(
        "SELECT (SELECT count(*)::int FROM clients) AS clients, (SELECT count(*)::int FROM entries WHERE status = 'active') AS entries, (SELECT count(*)::int FROM users WHERE active) AS users"
      ),
      db.query<{ happened_at: string; data: { clientName?: string; importedBy?: string; addedCount?: number } }>('SELECT happened_at, data FROM history ORDER BY happened_at DESC LIMIT 1'),
      jobs.runs(),
      db.query<{ n: number }>("SELECT count(*)::int AS n FROM pending_imports WHERE status = 'pending'"),
      db.query<{ n: number }>('SELECT count(*)::int AS n FROM cti_cache')
    ]);
    const hops = app.get('trust proxy');
    return res.json({
      version: process.env.RENDER_GIT_COMMIT?.slice(0, 7) || null,
      uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
      database: { kind: db.kind, ok: true, latencyMs: dbLatencyMs, ...counts[0] },
      cti: { ...ctiConfigured(), cachedIps: cacheCount[0]?.n ?? 0 },
      ai: { configured: aiConfigured(), model: aiSettings().model || null, baseUrl: aiSettings().baseUrl || null },
      email: {
        configured: smtpConfigured(),
        reportRecipients: recipients('REPORT_EMAILS').length,
        backupRecipients: recipients('BACKUP_EMAILS').length
      },
      jobs: runs,
      pendingApprovals: pending[0]?.n ?? 0,
      lastImport: lastImport[0]
        ? { at: new Date(lastImport[0].happened_at).toISOString(), client: lastImport[0].data.clientName, by: lastImport[0].data.importedBy, added: lastImport[0].data.addedCount }
        : null,
      proxy: {
        trustProxyHops: hops,
        seenIp: req.ip,
        forwardedChain: req.get('x-forwarded-for') || null,
        ips: req.ips
      }
    });
  } catch (error) {
    return res.json({ database: { kind: db.kind, ok: false, error: error instanceof Error ? error.message : 'Falha' } });
  }
});

// Contagem leve de pendências para o menu (qualquer usuário: admin vê as da equipe; analista, as próprias).
app.get('/api/notifications', async (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const actor = res.locals.actor as Actor;
    const pending = await db.query<{ n: number }>(
      actor.role === 'admin'
        ? "SELECT count(*)::int AS n FROM pending_imports WHERE status = 'pending'"
        : "SELECT count(*)::int AS n FROM pending_imports WHERE status = 'pending' AND requested_by = $1",
      actor.role === 'admin' ? [] : [actor.username]
    );
    const failed = actor.role === 'admin' ? (await jobs.runs()).filter((r) => r.lastError) : [];
    return res.json({ pendingApprovals: pending[0]?.n ?? 0, failedJobs: failed.map((r) => r.job) });
  } catch (error) {
    return sendError(res, error);
  }
});

const adminAction = rateLimit('ação administrativa', 6);
app.post('/api/status/test-cti', adminOnly, adminAction, async (_req, res) => {
  try {
    return res.json(await cti.testKeys());
  } catch (error) {
    return sendError(res, error);
  }
});

app.post('/api/status/test-ai', adminOnly, adminAction, async (_req, res) => {
  try {
    return res.json(await ai.test());
  } catch (error) {
    return res.status(400).json({ error: aiErrorMessage(error) });
  }
});

app.post('/api/status/test-email', adminOnly, adminAction, async (_req, res) => {
  try {
    const to = [...new Set([...recipients('REPORT_EMAILS'), ...recipients('BACKUP_EMAILS')])];
    await sendMail(to, 'GuardList · teste de e-mail', '<p>O envio de e-mails do GuardList está funcionando.</p>');
    return res.json({ ok: true, to });
  } catch (error) {
    return res.status(400).json({ error: error instanceof Error ? error.message : 'Falha no envio.' });
  }
});

app.post('/api/status/run/:job', adminOnly, adminAction, async (req, res) => {
  try {
    const actor = res.locals.actor as Actor;
    const detail = req.params.job === 'backup' ? await jobs.runBackup(actor) : req.params.job === 'monthly_report' ? await jobs.runMonthlyReport(actor) : null;
    if (!detail) return res.status(404).json({ error: 'Rotina desconhecida.' });
    return res.json({ ok: true, detail });
  } catch (error) {
    return res.status(400).json({ error: error instanceof Error ? error.message : 'Falha ao executar.' });
  }
});

// Cofre de senhas (DonutVault) em /cofre. Ele tem banco próprio (DONUTVAULT_DATABASE_URL) e nunca
// usa o DATABASE_URL da equipe. Sem banco, sem build ou com falha na migração, /cofre mostra um aviso
// e o GuardList segue normal.
const cofreUnavailable = (motivo: string): RequestHandler => (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.status(503).type('text').send(`O cofre não está disponível neste servidor: ${motivo}`);
};
// "/cofre" sem a barra final vira "/cofre/", para os caminhos relativos do app funcionarem.
app.use((req, res, next) => {
  if (req.path !== '/cofre') return next();
  const query = req.originalUrl.slice(req.originalUrl.indexOf('?') >= 0 ? req.originalUrl.indexOf('?') : req.originalUrl.length);
  return res.redirect(301, `/cofre/${query}`);
});
// Só entra no cofre quem está logado no GuardList como administrador liberado pelo master. Páginas sem
// permissão voltam para o login do GuardList; a API do cofre responde 401/403.
app.use('/cofre', async (req, res, next) => {
  const row = await currentUser(req).catch(() => null);
  if (row && canOpenVault(row)) return next();
  res.setHeader('Cache-Control', 'no-store');
  if (req.path.startsWith('/api/')) {
    return res.status(row ? 403 : 401).json({ error: row ? 'Sem acesso ao cofre de senhas.' : 'Entre no GuardList para usar o cofre.' });
  }
  if (row) return res.status(403).type('text').send('Sua conta do GuardList não tem acesso ao cofre de senhas. Peça ao usuário master.');
  return res.redirect(302, '/');
});
if (!process.env.DONUTVAULT_DATABASE_URL && !process.env.DONUTVAULT_SQL_HOST) {
  app.use('/cofre', cofreUnavailable('falta configurar DONUTVAULT_DATABASE_URL.'));
} else if (!existsSync(path.join(rootDir, 'cofre', 'dist', 'index.html'))) {
  app.use('/cofre', cofreUnavailable('o build do cofre não foi gerado (npm run build:cofre).'));
} else {
  try {
    process.env.DONUTVAULT_EMBEDDED = '1';
    // Caminho em variável: o tsc do GuardList não entra no código do cofre, que tem tsconfig próprio.
    const cofreDir = './cofre';
    const { migrateDonutVaultDatabase } = (await import(`${cofreDir}/src/db/migrateDatabase.ts`)) as { migrateDonutVaultDatabase: () => Promise<void> };
    await migrateDonutVaultDatabase();
    const { createDonutVaultApp } = (await import(`${cofreDir}/server.ts`)) as { createDonutVaultApp: (o: { embedded: true }) => Promise<RequestHandler> };
    app.use('/cofre', await createDonutVaultApp({ embedded: true }));
    console.log('Cofre (DonutVault) disponível em /cofre.');
  } catch (error) {
    console.error('Cofre indisponível: falha ao preparar o banco ou o servidor do cofre.', error instanceof Error ? error.message : error);
    app.use('/cofre', cofreUnavailable('falha ao preparar o banco do cofre.'));
  }
}

app.use('/api', (_req, res) => res.status(404).json({ error: 'Rota de API não encontrada.' }));

const originFor = (req: express.Request): string => {
  if (/^https?:\/\/[a-z0-9.-]+(:\d+)?$/i.test(configuredOrigin)) return configuredOrigin;
  const hostHeader = req.get('host') || '';
  return /^[a-z0-9.-]+(:\d+)?$/i.test(hostHeader) ? `${req.protocol}://${hostHeader}` : '';
};

app.use(agentRouter(originFor));

if (production) {
  // index.html recebe a origem pública para que og:image tenha URL absoluta (exigida pelas prévias de link).
  const indexHtml = readFileSync(path.join(rootDir, 'dist', 'index.html'), 'utf8').replace(STATIC_HOME_MARK, staticHome());
  const sendIndex: RequestHandler = (req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    const origin = originFor(req);
    res.type('html').send(indexHtml.replace(HEAD_MARK, headTags(origin)).replaceAll('__APP_ORIGIN__', origin));
  };

  app.use(express.static(path.join(rootDir, 'dist'), { index: false }));
  // O app vive todo em "/": qualquer outro caminho não existe.
  app.get('/', sendIndex);
  app.get('*', notFound);
} else {
  const { createServer } = await import('vite');
  const vite = await createServer({ root: rootDir, server: { middlewareMode: true }, appType: 'spa' });
  app.use(vite.middlewares);
}

app.listen(port, host, () => {
  console.log(`GuardList disponível em http://${host}:${port}`);
});
