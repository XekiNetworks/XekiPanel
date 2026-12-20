import type { FastifyReply, FastifyRequest } from 'fastify';
import type { UserView } from '@xekipanel/protocol';
import type { JwtUserPayload } from './realtime/client-gateway.js';

declare module 'fastify' {
  interface FastifyInstance {
    authenticate: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
  interface FastifyRequest {
    authUser: UserView | null;
  }
}

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: JwtUserPayload;
    user: JwtUserPayload;
  }
}
