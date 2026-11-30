import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { EpodConfig } from '@tingting/shared';
import { appSettingsClient } from '../api/appSettingsClient';
import { driverClient } from '../api/driverClient';
import { qk } from '../api/keys';

/**
 * CR12-05 (SIL-1466) — the runtime e-POD completion switch.
 *
 * Driver screens call `useEpodConfig` (driver-reachable
 * /api/driver/me/epod-config); the admin application-settings page calls
 * `useAdminEpodConfig` + `useSaveEpodConfig` (config-gated /api/epod-config,
 * PUT ADMIN-only). Two query keys on purpose: the endpoints answer under
 * different role gates, so a cached answer from one must never stand in
 * for the other.
 */
export function useEpodConfig() {
  return useQuery({
    queryKey: qk.epodConfig.driver,
    queryFn: () => driverClient.getEpodConfig(),
    staleTime: 30_000,
  });
}

export function useAdminEpodConfig() {
  return useQuery({
    queryKey: qk.epodConfig.admin,
    queryFn: () => appSettingsClient.getEpodConfig(),
    staleTime: 30_000,
  });
}

export function useSaveEpodConfig() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (settings: EpodConfig) => appSettingsClient.saveEpodConfig(settings),
    onSuccess: (settings) => {
      queryClient.setQueryData(qk.epodConfig.admin, settings);
      queryClient.invalidateQueries({ queryKey: qk.epodConfig.driver });
    },
  });
}
