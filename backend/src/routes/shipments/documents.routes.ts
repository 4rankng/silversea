// Shipment attachment leaf — documents, declarations, and containers.
//
// `/:id/documents` attach/replace (metadata only — bytes go via `/api/upload`),
// `/:id/declarations` (tờ khai) create/update, and the `/:id/containers`
// read/reconcile pair. All writes use the idempotent `runShipmentWrite`
// envelope with the intake mutation roles.

import { Router } from 'express';
import {
  Role,
  SHIPMENT_INTAKE_MUTATION_ROLES,
  attachShipmentDocumentSchema,
  shipmentContainerBatchSchema,
} from '@tingting/shared';
import { z } from 'zod';
import type { Request, Response } from 'express';
import {
  getShipment,
  getShipmentDetail,
  attachShipmentDocument,
  upsertShipmentDeclaration,
  deleteShipmentDeclaration,
  replaceShipmentDocument,
  batchUpsertShipmentContainers,
} from '../../services/shipment.service';
import {
  findDeclarationReferenceConflict,
  throwShipmentReferenceConflict,
} from '../../services/shipment-lifecycle-shared.service';
import { requireRoles } from '../../middleware/casbin';
import { getUser } from '../../middleware/auth';
import { assertCusLotVisible } from '../../services/cus-visibility.service';
import { SHIPMENT_AUDIT_SCOPES, withShipmentAuditDiff } from '../../services/shipment-audit-diff.service';
import { asyncHandler } from '../../middleware/asyncHandler';
import { throwValidation } from '../../lib/validation';
import { IDEMPOTENCY_ENDPOINTS } from '../../services/idempotency.service';
import { declareMaterialWrite } from '../../middleware/material-write';
import {
  parseId,
  runShipmentWrite,
  sendShipmentWrite,
} from './shipment-shared';

const shipmentDeclarationSchema = z.object({
  declarationNumber: z.string().trim().max(50).optional().nullable(),
  issuedAt: z.string().trim().min(1).optional().nullable(),
  scope: z.enum(['SINGLE', 'SHARED']).optional(),
  note: z.string().trim().optional().nullable(),
});

const replaceShipmentDocumentSchema = z.object({
  expectedVersion: z.number().int().nonnegative('expectedVersion là bắt buộc để kiểm soát đồng thời'),
  storageKey: z.string().trim().min(1, 'storageKey là bắt buộc').max(255),
  expiresAt: z.string().trim().min(1).optional().nullable(),
});

const documentsRoutes = Router()

// ─── POST /:id/documents — record an uploaded document's metadata ──────────
//
// The file bytes themselves are uploaded via `/api/upload`; this endpoint
// records the resulting `storageKey` against the shipment. A future Wave 2
// portal variant may accept multipart directly.
documentsRoutes.post(
  '/:id/documents', declareMaterialWrite('shipments.documents.attach', { method: 'POST', path: '/api/shipments/:id/documents' }), 
  requireRoles(Role.ADMIN, Role.MANAGER, Role.CUS),
  asyncHandler(async (req: Request, res: Response) => {
    const id = parseId(req, res);
    if (id === null) return;
    // Nhóm CUS: lô ngoài phạm vi = 404 như lô không tồn tại.
    await assertCusLotVisible(id, getUser(req));
    const parsed = attachShipmentDocumentSchema.safeParse(req.body);
    if (!parsed.success) throwValidation(parsed.error);
    const user = getUser(req);
    const { result } = await runShipmentWrite(
      req,
      IDEMPOTENCY_ENDPOINTS.SHIPMENT_DOCUMENT_ATTACH,
      { shipmentId: id, data: parsed.data },
      async (tx) => {
        const shipment = await getShipment(id, tx);
        const doc = await attachShipmentDocument(id, {
          type: parsed.data.type,
          storageKey: parsed.data.storageKey,
          uploadedBy: user.userId,
        }, user, tx);
        return {
          body: doc,
          status: 201,
          auditEntityId: id,
          auditEntityKey: shipment.shipmentCode ?? "Lô hàng chưa có mã",
        };
      },
    );
    sendShipmentWrite(res, result);
  }),
);

documentsRoutes.post(
  '/:id/documents/:documentId/replace', declareMaterialWrite('shipments.documents.replace', { method: 'POST', path: '/api/shipments/:id/documents/:documentId/replace' }), 
  requireRoles(Role.ADMIN, Role.MANAGER, Role.CUS),
  asyncHandler(async (req: Request, res: Response) => {
    const shipmentId = parseId(req, res);
    if (shipmentId === null) return;
    // Nhóm CUS: lô ngoài phạm vi = 404 như lô không tồn tại.
    await assertCusLotVisible(shipmentId, getUser(req));
    const documentId = parseInt(req.params.documentId as string, 10);
    if (!Number.isInteger(documentId) || documentId <= 0) {
      res.status(400).json({ error: 'ID tài liệu không hợp lệ' });
      return;
    }
    const parsed = replaceShipmentDocumentSchema.safeParse(req.body);
    if (!parsed.success) throwValidation(parsed.error);
    const user = getUser(req);
    const { result } = await runShipmentWrite(
      req,
      IDEMPOTENCY_ENDPOINTS.SHIPMENT_DOCUMENT_REPLACE,
      { shipmentId, documentId, data: parsed.data },
      async (tx) => {
        const shipment = await getShipment(shipmentId, tx);
        const replaced = await replaceShipmentDocument(shipmentId, documentId, {
          expectedVersion: parsed.data.expectedVersion,
          storageKey: parsed.data.storageKey,
          expiresAt: parsed.data.expiresAt ?? null,
          uploadedBy: user.userId,
        }, user, tx);
        return {
          body: replaced,
          status: 201,
          auditEntityId: shipment.id,
          auditEntityKey: shipment.shipmentCode ?? "Lô hàng chưa có mã",
        };
      },
    );
    sendShipmentWrite(res, result);
  }),
);

documentsRoutes.post(
  '/:id/declarations', declareMaterialWrite('shipments.declarations.create', { method: 'POST', path: '/api/shipments/:id/declarations' }), 
  requireRoles(...SHIPMENT_INTAKE_MUTATION_ROLES),
  asyncHandler(async (req: Request, res: Response) => {
    const shipmentId = parseId(req, res);
    if (shipmentId === null) return;
    // Nhóm CUS: lô ngoài phạm vi = 404 như lô không tồn tại.
    await assertCusLotVisible(shipmentId, getUser(req));
    const parsed = shipmentDeclarationSchema.safeParse(req.body);
    if (!parsed.success) throwValidation(parsed.error);
    const user = getUser(req);
    const { result } = await runShipmentWrite(
      req,
      IDEMPOTENCY_ENDPOINTS.SHIPMENT_DECLARATION_CREATE,
      { shipmentId, data: parsed.data },
      async (tx) => withShipmentAuditDiff(
        res.locals,
        { executor: tx, shipmentId, scope: SHIPMENT_AUDIT_SCOPES.declarations },
        async () => {
          const shipment = await getShipment(shipmentId, tx);
          // Customer feedback 2026-09-07: block creating a declaration whose
          // `declarationNumber` already belongs to another active shipment.
          const incomingDeclaration = parsed.data.declarationNumber?.trim();
          if (incomingDeclaration) {
            const conflict = await findDeclarationReferenceConflict(
              tx,
              incomingDeclaration,
              shipmentId,
            );
            if (conflict) {
              throwShipmentReferenceConflict(conflict, 'declaration');
            }
          }
          const declaration = await upsertShipmentDeclaration(shipmentId, {
            declarationNumber: parsed.data.declarationNumber ?? null,
            issuedAt: parsed.data.issuedAt ?? null,
            scope: parsed.data.scope,
            note: parsed.data.note ?? null,
            updatedBy: user.userId,
          }, user, tx);
          return {
            body: declaration,
            status: 201,
            auditEntityId: shipment.id,
            auditEntityKey: shipment.shipmentCode ?? "Lô hàng chưa có mã",
          };
        },
      ),
    );
    sendShipmentWrite(res, result);
  }),
);

documentsRoutes.put(
  '/:id/declarations/:declarationId', declareMaterialWrite('shipments.declarations.update', { method: 'PUT', path: '/api/shipments/:id/declarations/:declarationId' }), 
  requireRoles(...SHIPMENT_INTAKE_MUTATION_ROLES),
  asyncHandler(async (req: Request, res: Response) => {
    const shipmentId = parseId(req, res);
    if (shipmentId === null) return;
    // Nhóm CUS: lô ngoài phạm vi = 404 như lô không tồn tại.
    await assertCusLotVisible(shipmentId, getUser(req));
    const declarationId = parseInt(req.params.declarationId as string, 10);
    if (!Number.isInteger(declarationId) || declarationId <= 0) {
      res.status(400).json({ error: 'ID tờ khai không hợp lệ' });
      return;
    }
    const parsed = shipmentDeclarationSchema.safeParse(req.body);
    if (!parsed.success) throwValidation(parsed.error);
    const user = getUser(req);
    const { result } = await runShipmentWrite(
      req,
      IDEMPOTENCY_ENDPOINTS.SHIPMENT_DECLARATION_UPDATE,
      { shipmentId, declarationId, data: parsed.data },
      async (tx) => withShipmentAuditDiff(
        res.locals,
        { executor: tx, shipmentId, scope: SHIPMENT_AUDIT_SCOPES.declarations },
        async () => {
          const shipment = await getShipment(shipmentId, tx);
          const incomingDeclaration = parsed.data.declarationNumber?.trim();
          if (incomingDeclaration) {
            const conflict = await findDeclarationReferenceConflict(
              tx,
              incomingDeclaration,
              shipmentId,
            );
            if (conflict) {
              throwShipmentReferenceConflict(conflict, 'declaration');
            }
          }
          const declaration = await upsertShipmentDeclaration(shipmentId, {
            id: declarationId,
            declarationNumber: parsed.data.declarationNumber ?? null,
            issuedAt: parsed.data.issuedAt ?? null,
            scope: parsed.data.scope,
            note: parsed.data.note ?? null,
            updatedBy: user.userId,
          }, user, tx);
          return {
            body: declaration,
            status: 200,
            auditEntityId: shipment.id,
            auditEntityKey: shipment.shipmentCode ?? "Lô hàng chưa có mã",
          };
        },
      ),
    );
    sendShipmentWrite(res, result);
  }),
);

// ─── DELETE /:id/declarations/:declarationId — remove one tờ khai (card 20260921_3) ──
documentsRoutes.delete(
  '/:id/declarations/:declarationId', declareMaterialWrite('shipments.declarations.delete', { method: 'DELETE', path: '/api/shipments/:id/declarations/:declarationId' }), 
  requireRoles(...SHIPMENT_INTAKE_MUTATION_ROLES),
  asyncHandler(async (req: Request, res: Response) => {
    const shipmentId = parseId(req, res);
    if (shipmentId === null) return;
    // Nhóm CUS: lô ngoài phạm vi = 404 như lô không tồn tại.
    await assertCusLotVisible(shipmentId, getUser(req));
    const declarationId = parseInt(req.params.declarationId as string, 10);
    if (!Number.isInteger(declarationId) || declarationId <= 0) {
      res.status(400).json({ error: 'ID tờ khai không hợp lệ' });
      return;
    }
    const user = getUser(req);
    const { result } = await runShipmentWrite(
      req,
      IDEMPOTENCY_ENDPOINTS.SHIPMENT_DECLARATION_DELETE,
      { shipmentId, declarationId },
      async (tx) => {
        const shipment = await getShipment(shipmentId, tx);
        const deleted = await deleteShipmentDeclaration(shipmentId, declarationId, user, tx);
        return {
          body: deleted,
          status: 200,
          auditEntityId: shipment.id,
          auditEntityKey: shipment.shipmentCode ?? "Lô hàng chưa có mã",
        };
      },
    );
    sendShipmentWrite(res, result);
  }),
);

// ─── GET /:id/containers — list shipment containers ────────────────────────
documentsRoutes.get('/:id/containers', asyncHandler(async (req: Request, res: Response) => {
  const id = parseId(req, res);
  if (id === null) return;
  // SIL-1526 drill-down (owner CT0 08/12): READ has no lot-scope gate — a row
  // visible on either chứng-từ list always opens. PUT below keeps its guard.
  // 404 if the shipment itself is missing, rather than returning an empty
  // list that would mask the missing parent.
  const detail = await getShipmentDetail(id, getUser(req));
  res.json({ items: detail.containers });
}));

// ─── PUT /:id/containers — full reconcile of shipment containers ───────────
documentsRoutes.put(
  '/:id/containers', declareMaterialWrite('shipments.containers.reconcile', { method: 'PUT', path: '/api/shipments/:id/containers' }), 
  requireRoles(...SHIPMENT_INTAKE_MUTATION_ROLES),
  asyncHandler(async (req: Request, res: Response) => {
    const id = parseId(req, res);
    if (id === null) return;
    // Nhóm CUS: lô ngoài phạm vi = 404 như lô không tồn tại.
    await assertCusLotVisible(id, getUser(req));
    const parsed = shipmentContainerBatchSchema.safeParse(req.body);
    if (!parsed.success) throwValidation(parsed.error);
    const user = getUser(req);
    const { result } = await runShipmentWrite(
      req,
      IDEMPOTENCY_ENDPOINTS.SHIPMENT_CONTAINERS_RECONCILE,
      { shipmentId: id, data: parsed.data },
      async (tx) => {
        const reconciled = await batchUpsertShipmentContainers(
          id,
          user.userId,
          parsed.data.expectedVersion,
          parsed.data.containers,
          user,
          tx,
        );
        return {
          body: reconciled,
          status: 200,
          auditEntityId: id,
        };
      },
    );
    // Report both the reconciled ids (what the caller asked for) and the full
    // refreshed list (what the UI needs to re-render). Mirrors the trips
    // containers PUT response contract.
    sendShipmentWrite(res, result);
  }),
);

export { documentsRoutes };
