import { Navigate, useParams } from 'react-router-dom';
import { Role } from '@tingting/shared';
import { useAuth } from '../../hooks/useAuth';
import { ShipmentCreateWorkspace } from '../../features/shipments/create/ShipmentCreateWorkspace';

/**
 * SIL-171 (FB-147): /shipments/:id/edit — the "Sửa lô" surface. The SAME
 * Tạo lô hàng workspace in edit mode (same fields, same layout, same
 * validation; submit PATCHes the lot). An invalid id lands on the detail
 * route's own not-found handling instead of a broken form.
 *
 * SIL-1508 (DIS-09): the PHÂN XE contact edit rides the same host-owned-role
 * law as the /shipments drawer — the BE plan endpoint's requireRoles
 * (ADMIN/MANAGER/DISPATCHER). The route guard (shipmentEditorOnly) admits
 * CUS too, and CUS reads the recorded contact read-only.
 */
export default function ClerkShipmentEditPage() {
  const { id } = useParams<{ id: string }>();
  // SIL-1508 seam: useAuth() is null outside AuthProvider (bare test renders
  // and any future un-wired host) — degrade to logged-out instead of crash.
  const { user } = useAuth() ?? { user: null };
  const shipmentId = Number(id);
  if (!Number.isInteger(shipmentId) || shipmentId <= 0) {
    return <Navigate to="/shipments" replace />;
  }
  const canEditDriverContact = !!user?.role && (user.role === Role.ADMIN || user.role === Role.MANAGER || user.role === Role.DISPATCHER);
  return <ShipmentCreateWorkspace editTarget={{ shipmentId, canEditDriverContact }} />;
}
