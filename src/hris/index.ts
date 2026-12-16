// Note: no provider factory yet — HRIS_PROVIDER=mock is validated by config, and the
// Mock HRIS implementation is delivered in M3.
export {
  hrisCapabilities,
  notSupported,
  type CanonicalEmployeeRef,
  type CapabilityMatrix,
  type CapabilitySupport,
  type EmployeeId,
  type EntraObjectId,
  type HRISProvider,
  type HrisCallContext,
  type HrisCapability,
  type HrisErrorKind,
  type HrisResult,
} from './interfaces/hris-provider';
