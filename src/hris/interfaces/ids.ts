declare const employeeIdBrand: unique symbol;
declare const entraObjectIdBrand: unique symbol;

/** Stable HRIS-side employee identifier. Never an email address. */
export type EmployeeId = string & { readonly [employeeIdBrand]: true };
/** Microsoft Entra object ID (oid claim) of a tenant member. */
export type EntraObjectId = string & { readonly [entraObjectIdBrand]: true };
