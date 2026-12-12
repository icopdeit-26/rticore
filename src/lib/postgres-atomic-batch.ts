export type BatchResult = {rows: Record<string, unknown>[]; rowCount?: number | null; command?: string};
export type BatchClient = {query(text:string,params?:unknown[]):Promise<BatchResult>;release(error?:Error):void};
export async function executeAtomicBatch(pool:{connect():Promise<BatchClient>},statements:{sql:string;args:unknown[]}[]):Promise<BatchResult[]>{
  const client=await pool.connect();
  let discard:Error|undefined;
  let phase:'begin'|'work'|'commit'='begin';
  try{
    await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
    phase='work';
    const prior=await client.query("SELECT nullif(current_setting('rticore.tenant_id',true),'') AS tenant, nullif(current_setting('rticore.legal_entity_id',true),'') AS entity, nullif(current_setting('rticore.report_owner_email',true),'') AS owner, nullif(current_setting('rticore.cams_source_tenant_id',true),'') AS source");
    if(prior.rows.length!==1||!['tenant','entity','owner','source'].every(k=>prior.rows[0][k]===null)){
      discard=new Error('Unexpected pooled atomic scope');
      throw Error('ATOMIC_SCOPE_POOL_CONTAMINATED');
    }
    const results:BatchResult[]=[];
    let changes = 0;
    for(const statement of statements){
      const sql = statement.sql.replace(/\bchanges\s*\(\s*\)/gi, String(changes));
      const result = await client.query(sql,statement.args);
      changes = result.rowCount ?? 0;
      results.push(result);
    }
    phase='commit';
    await client.query('COMMIT');
    return results;
  }catch(error){
    if(phase!=='work')discard=new Error('Atomic transaction boundary uncertain');
    try{await client.query('ROLLBACK');}catch{discard=new Error('Rollback failed');}
    throw error;
  }finally{client.release(discard);}
}
