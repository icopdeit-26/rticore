/**
 * Classify database failures without exposing them. PostgreSQL reports constraint and
 * serialization problems with SQLSTATE codes and lower-case text; SQLite uses upper-case text.
 * Matching only the SQLite wording returned raw PostgreSQL messages (table and constraint
 * names) to the browser and hid optimistic-lock conflicts behind the wrong status.
 */
const code=(e:unknown)=>typeof e==='object'&&e!==null&&'code' in e&&typeof (e as {code:unknown}).code==='string'?(e as {code:string}).code:'';
/** Unique/foreign-key/check violation, serialization failure or deadlock: reload and retry. */
export function isDatabaseConflict(e:unknown):boolean{
 return /^(?:23\d{3}|40001|40P01)$/.test(code(e))||/FLOW_CONFLICT|\b(?:CHECK|UNIQUE|FOREIGN KEY) constraint|could not serialize|deadlock detected/i.test(String(e));
}
export function isDatabaseError(e:unknown):boolean{
 return isDatabaseConflict(e)||/^(?:[0-9A-Z]{5}|ERR_SQLITE_ERROR|ECONN[A-Z]+|ETIMEDOUT|ENOTFOUND|EAI_AGAIN)$/.test(code(e))||
  /SQLITE_|D1_ERROR|(?:UNSCOPED|ATOMIC|ENTITY)_[A-Z_]+|RTICORE runtime not configured|Hostinger requires|\b(?:relation|column|function) "[^"]*" does not exist|permission denied for|connection terminated|timeout exceeded when trying to connect/i.test(String(e));
}
