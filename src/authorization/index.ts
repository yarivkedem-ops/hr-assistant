export {
  authorize,
  capabilitiesOf,
  type AuthorizeContext,
  type Capability,
  type Decision,
  type DenyReason,
  type Resource,
} from './authorize';
export {
  actions,
  isAction,
  POLICY,
  type Action,
  type ActionPolicy,
  type Grant,
  type Relation,
} from './policy';
export { noRelationships, type RelationshipResolver } from './relationships';
export { hrisRelationships } from './hris-relationships';
export { demoHrScopes, noHrScopes, type HrScopeResolver } from './hr-scopes';
