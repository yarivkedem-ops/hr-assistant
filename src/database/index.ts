// Runtime-safe exports only. The migration runner lives at `@hr/database/migrate`
// so the API bundle never includes it.
export {
  checkDatabaseReadiness,
  createPool,
  type DatabaseConfig,
  type ReadinessResult,
} from './pool';
export { inTransaction, type TransactionGuards } from './transaction';
