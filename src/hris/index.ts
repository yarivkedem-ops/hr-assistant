export {
  hrisCapabilities,
  notSupported,
  type CapabilityMatrix,
  type CapabilitySupport,
  type EmployeeId,
  type EntraObjectId,
  type HRISProvider,
  type HrisCallContext,
  type HrisCapability,
  type HrisErrorCode,
  type HrisErrorKind,
  type HrisResult,
  type LeaveRequestFilter,
  type OnboardingCapabilities,
} from './interfaces/hris-provider';
export * from './model/canonical';
export { createHRISProvider, type HrisProviderOptions } from './factory';
