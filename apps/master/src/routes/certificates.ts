import type { FastifyInstance } from 'fastify';
import {
  CreateCertificateRequestSchema,
  DeployCertificateRequestSchema,
  UploadCertificateRequestSchema,
} from '@xekipanel/protocol';
import type { CertificateService } from '../services/certificate-service.js';
import { parseWith } from './util.js';

export function registerCertificateRoutes(app: FastifyInstance, deps: { certificates: CertificateService }): void {
  const { certificates } = deps;

  app.get('/api/certificates', { preHandler: app.authenticate }, async () => {
    return { certificates: certificates.listCertificates() };
  });

  app.post('/api/certificates', { preHandler: app.authenticate }, async (request) => {
    const input = parseWith(CreateCertificateRequestSchema, request.body ?? {}, '证书参数无效');
    return { certificate: await certificates.requestCertificate(input) };
  });

  app.post('/api/certificates/upload', { preHandler: app.authenticate }, async (request) => {
    const input = parseWith(UploadCertificateRequestSchema, request.body ?? {}, '上传的证书参数无效');
    return { certificate: await certificates.uploadCertificate(input) };
  });

  app.get<{ Params: { certificateId: string } }>(
    '/api/certificates/:certificateId',
    { preHandler: app.authenticate },
    async (request) => ({ certificate: certificates.getCertificateDetail(request.params.certificateId) }),
  );

  app.post<{ Params: { certificateId: string } }>(
    '/api/certificates/:certificateId/verify',
    { preHandler: app.authenticate },
    async (request) => ({ certificate: await certificates.verifyPendingCertificate(request.params.certificateId) }),
  );

  app.post<{ Params: { certificateId: string } }>(
    '/api/certificates/:certificateId/renew',
    { preHandler: app.authenticate },
    async (request) => ({ certificate: await certificates.renewCertificate(request.params.certificateId) }),
  );

  app.post<{ Params: { certificateId: string } }>(
    '/api/certificates/:certificateId/deploy',
    { preHandler: app.authenticate },
    async (request) => {
      const input = parseWith(DeployCertificateRequestSchema, request.body ?? {}, '部署参数无效');
      return { deployment: await certificates.deployCertificate(request.params.certificateId, input.nodeId) };
    },
  );

  app.delete<{ Params: { certificateId: string } }>(
    '/api/certificates/:certificateId',
    { preHandler: app.authenticate },
    async (request) => {
      certificates.deleteCertificate(request.params.certificateId);
      return { ok: true };
    },
  );
}
