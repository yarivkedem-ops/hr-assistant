// Runtime exports only. Synthetic token minting lives at `@hr/identity/testing`.
export {
  assignableRoles,
  roles,
  rolesFromClaim,
  type AssignableRole,
  type AuthenticatedActor,
  type EmployeeLink,
  type Role,
} from './actor';
export { MAX_TOKEN_LENGTH, parseBearer, type BearerParseResult } from './bearer';
export {
  ALLOWED_ALGORITHMS,
  createTokenVerifier,
  entraIssuer,
  entraKeySource,
  localKeySource,
  localKeySourceFromFile,
  MAX_TOKEN_AGE_SECONDS,
  type TokenRejectReason,
  type TokenVerification,
  type TokenVerifier,
  type TokenVerifierOptions,
} from './token-verifier';
export {
  createHrisIdentityMapper,
  noIdentityLink,
  type IdentityMapper,
  type LinkOutcome,
} from './identity-mapper';
