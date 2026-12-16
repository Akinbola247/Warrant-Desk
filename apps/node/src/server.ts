/**
 * The node's HTTP surface. Nothing here is secret: dealings are sealed to
 * their recipient and signed by this node, disclosures are sealed to the
 * warrant's delivery key, and the event index is public chain data.
 */
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import { StrKey } from '@stellar/stellar-sdk';
import Fastify, { type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import { z } from 'zod';
import { type CustodianNode, NodeError } from './node.js';

const seat = z.coerce.number().int().min(1).max(3);
const warrantId = z.string().regex(/^\d{1,20}$/).transform(BigInt);

export async function buildServer(node: CustodianNode, opts: { logger?: FastifyBaseLogger } = {}): Promise<FastifyInstance> {
  const app = Fastify({ ...(opts.logger ? { loggerInstance: opts.logger } : { logger: false }), bodyLimit: 64 * 1024 });
  await app.register(cors, { origin: true, methods: ['GET', 'POST'] });
  await app.register(rateLimit, { global: false });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof z.ZodError) return reply.code(400).send({ error: 'bad request', issues: err.issues });
    if (err instanceof NodeError) return reply.code(err.status).send({ error: err.message, refusal: err.refusal });
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status < 500) return reply.code(status).send({ error: (err as Error).message });
    app.log.error(err);
    return reply.code(500).send({ error: 'internal error' });
  });

  app.get('/health', async () => ({ ok: true }));

  app.get('/status', async () => node.status());

  /** This node's dealing for one recipient in the current round. */
  app.get('/dkg/:round/dealing/:seat', async (req, reply) => {
    const p = z.object({ round: z.string().max(64), seat }).parse(req.params);
    const m = node.dealingFor(p.round, p.seat as 1 | 2 | 3);
    if (!m) return reply.code(404).send({ error: 'no dealing for that round' });
    return m;
  });

  /** Indexed token events, for a node filling a gap past RPC retention. */
  app.get('/index/events', async (req) => {
    const q = z.object({ after: z.string().max(64).optional(), limit: z.coerce.number().int().min(1).max(500).default(200) }).parse(req.query);
    return { events: node.index.page(q.after, q.limit) };
  });

  /**
   * An authority asks for this node's disclosure of an approved warrant.
   * Sealed warrants need the subject and salt they were filed with.
   */
  app.post('/warrants/:id/disclosure', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req) => {
    const { id } = z.object({ id: warrantId }).parse(req.params);
    const body = z
      .object({
        subject: z.string().refine((s) => StrKey.isValidEd25519PublicKey(s) || StrKey.isValidContract(s), 'not a Stellar address'),
        salt: z.string().regex(/^[0-9a-f]{64}$/),
      })
      .optional()
      .parse(req.body ?? undefined);
    const opening = body && { subject: body.subject, salt: Uint8Array.from(Buffer.from(body.salt, 'hex')) };
    return node.requestDisclosure(id, opening);
  });

  app.get('/warrants/:id/disclosure', async (req, reply) => {
    const { id } = z.object({ id: warrantId }).parse(req.params);
    const d = node.disclosure(id);
    if (!d) return reply.code(404).send({ error: 'this node has not disclosed that warrant' });
    return d;
  });

  return app;
}
